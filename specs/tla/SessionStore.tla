------------------------------ MODULE SessionStore ------------------------------
(***************************************************************************)
(* The session store design from the formal methods deep dive (Dec 13      *)
(* 2026). It was first checked by hand with a Python twin.                 *)
(*                                                                         *)
(* Two servers cache sessions; the store keeps one record per session.     *)
(* Mode "today": blind upsert, a cached copy is never reloaded, delete     *)
(*   leaves other servers' copies alone (v3.1.x as shipped).               *)
(* Mode "fixed": the design: compare-and-swap on a version, reload and     *)
(*   retry on conflict, delete leaves a tombstone.                         *)
(*                                                                         *)
(* In-flight requests are a sequence (in the order the Python model keeps  *)
(* them) so that TLC's distinct-state count can be compared with the       *)
(* Python model's count one for one.                                       *)
(***************************************************************************)
EXTENDS Integers, Sequences

CONSTANTS Servers, MaxStep, Concurrent, Mode

VARIABLES cache, db, acked, nxt, inflight, deleted
vars == <<cache, db, acked, nxt, inflight, deleted>>

NoCopy  == [some |-> FALSE, hist |-> <<>>, ver |-> 0]
Copy(h, v) == [some |-> TRUE, hist |-> h, ver |-> v]
NoRec   == [kind |-> "none", hist |-> <<>>, ver |-> 0]
Tomb    == [kind |-> "tomb", hist |-> <<>>, ver |-> 0]
Rec(h, v) == [kind |-> "rec", hist |-> h, ver |-> v]

InSeq(x, s) == \E i \in DOMAIN s : s[i] = x
Rest(k) == SubSeq(inflight, 1, k - 1) \o SubSeq(inflight, k + 1, Len(inflight))
ReadReq(s, st) == [srv |-> s, step |-> st, phase |-> "read", hist |-> <<>>, ver |-> 0]

Init == /\ cache = [s \in Servers |-> NoCopy]
        /\ db = NoRec /\ acked = {} /\ nxt = 1 /\ inflight = <<>> /\ deleted = FALSE

Send(s) ==
    /\ nxt <= MaxStep
    /\ Len(inflight) < (IF Concurrent THEN 2 ELSE 1)
    /\ inflight' = Append(inflight, ReadReq(s, nxt))
    /\ nxt' = nxt + 1
    /\ UNCHANGED <<cache, db, acked, deleted>>

\* A server reads: its cached copy if it has one, else the store.
Read(k) ==
    LET r == inflight[k] IN
    /\ r.phase = "read"
    /\ IF ~cache[r.srv].some /\ db.kind = "tomb"
       THEN /\ inflight' = Rest(k)          \* refused: session was deleted
            /\ UNCHANGED cache
       ELSE LET base == IF cache[r.srv].some THEN cache[r.srv]
                        ELSE IF db.kind = "rec" THEN Copy(db.hist, db.ver)
                        ELSE Copy(<<>>, 0)
                h == IF InSeq(r.step, base.hist) THEN base.hist ELSE Append(base.hist, r.step)
            IN /\ cache' = [cache EXCEPT ![r.srv] = Copy(h, base.ver)]
               /\ inflight' = Append(Rest(k), [r EXCEPT !.phase = "write", !.hist = h, !.ver = base.ver])
    /\ UNCHANGED <<db, acked, nxt, deleted>>

Write(k) ==
    LET r == inflight[k] IN
    /\ r.phase = "write"
    /\ IF Mode = "today"
       THEN /\ db' = Rec(r.hist, 0)
            /\ cache' = [cache EXCEPT ![r.srv] = Copy(r.hist, 0)]
            /\ acked' = acked \cup {r.step}
            /\ inflight' = Rest(k)
       ELSE LET cur == IF db.kind = "rec" THEN db.ver ELSE IF db.kind = "none" THEN 0 ELSE -1
            IN IF cur = r.ver
               THEN /\ db' = Rec(r.hist, r.ver + 1)
                    /\ cache' = [cache EXCEPT ![r.srv] = Copy(r.hist, r.ver + 1)]
                    /\ acked' = acked \cup {r.step}
                    /\ inflight' = Rest(k)
               ELSE IF db.kind = "tomb"
               THEN /\ cache' = [cache EXCEPT ![r.srv] = NoCopy]
                    /\ inflight' = Rest(k)
                    /\ UNCHANGED <<db, acked>>
               ELSE /\ cache' = [cache EXCEPT ![r.srv] = NoCopy]     \* reload and retry
                    /\ inflight' = Append(Rest(k), ReadReq(r.srv, r.step))
                    /\ UNCHANGED <<db, acked>>
    /\ UNCHANGED <<nxt, deleted>>

Evict(s) == /\ cache[s].some
            /\ cache' = [cache EXCEPT ![s] = NoCopy]
            /\ UNCHANGED <<db, acked, nxt, inflight, deleted>>

Delete(s) == /\ ~deleted /\ inflight = <<>> /\ db.kind # "none"
             /\ cache' = IF Mode = "fixed" THEN [cache EXCEPT ![s] = NoCopy] ELSE cache
             /\ db' = IF Mode = "fixed" THEN Tomb ELSE NoRec
             /\ deleted' = TRUE
             /\ UNCHANGED <<acked, nxt, inflight>>

Next == \/ \E s \in Servers : Send(s) \/ Evict(s) \/ Delete(s)
        \/ \E k \in 1..Len(inflight) : Read(k) \/ Write(k)

Spec == Init /\ [][Next]_vars

StoredSteps == {db.hist[i] : i \in DOMAIN db.hist}
NoLostAckedStep     == ~deleted => acked \subseteq StoredSteps
DeletedStaysDeleted == deleted => db.kind # "rec"
=============================================================================
