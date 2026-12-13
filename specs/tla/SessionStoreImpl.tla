---------------------------- MODULE SessionStoreImpl ----------------------------
(***************************************************************************)
(* The session store as the fix on branch test/session-store-two-instance  *)
(* implements it (Dec 13 2026). Results and run command in README.md.      *)
(*                                                                         *)
(* A step: read (refreshIfStale drops or reloads a stale cached copy,      *)
(* else load, else start at version 0), then write, conditional on the     *)
(* version read. A refused write is reported unsaved; the server drops     *)
(* its copy and the client resends. Delete removes the record and the      *)
(* deleting server's copy (and, with Markers = TRUE, leaves a marker).     *)
(*                                                                         *)
(* Versions = "counter": a new record starts at <<1, 1>> (first cut).      *)
(* Versions = "incarnation": each new record takes a fresh incarnation,    *)
(*   standing in for the random start version in the code.                 *)
(* NoDel = TRUE leaves delete out, to check concurrency alone.             *)
(*                                                                         *)
(* Markers = TRUE adds the deletion marker (Dec 13 2026): each in-memory   *)
(*   session belongs to one incarnation (a new one for a fresh session,    *)
(*   the record's for a loaded one); delete records the deleted record's   *)
(*   incarnation; a first save into an empty slot from a marked            *)
(*   incarnation is refused. Prune drops a marker once no copy of that     *)
(*   incarnation is left anywhere, which is what the 7-day keep window     *)
(*   stands for. With Markers = FALSE every incarnation is 0 and the spec  *)
(*   is the one checked before, state for state.                           *)
(* Poison = TRUE: a save that loses a race marks its in-memory copy dead,  *)
(*   so any other save still in flight from that same copy is refused too  *)
(*   (TLC found, with markers alone, a dead copy's later first save        *)
(*   bringing a deleted step back). Copies carry an object id for this.    *)
(* Legacy = TRUE starts with a record written by v3: no version, step 0,   *)
(*   incarnation 0 (LEGACY_INCARNATION).                                   *)
(***************************************************************************)
EXTENDS Integers, Sequences

CONSTANTS Servers, MaxStep, Concurrent, Versions, NoDel, Markers, Poison, Legacy

VARIABLES cache, db, acked, nxt, inflight, deleted, predel, creates, marks, incs, objs, dead
vars == <<cache, db, acked, nxt, inflight, deleted, predel, creates, marks, incs, objs, dead>>

Zero == <<0, 0>>
None == [some |-> FALSE, hist |-> <<>>, ver |-> Zero, inc |-> 0, oid |-> 0]   \* no record / no copy
Rec(h, v, i) == [some |-> TRUE, hist |-> h, ver |-> v, inc |-> i, oid |-> 0]
Copy(h, v, i, o) == [some |-> TRUE, hist |-> h, ver |-> v, inc |-> i, oid |-> o]

InSeq(x, s) == \E i \in DOMAIN s : s[i] = x
Rest(k) == SubSeq(inflight, 1, k - 1) \o SubSeq(inflight, k + 1, Len(inflight))
ReadReq(s, st) == [srv |-> s, step |-> st, phase |-> "read", hist |-> <<>>, ver |-> Zero, inc |-> 0, oid |-> 0]

\* acceptsVersion() in src/persistence/types.ts
\* plus the marker check, made only when the slot is empty
Accepts(exp, inc) == IF exp = Zero THEN (db.some /\ db.ver = Zero) \/ (~db.some /\ inc \notin marks)
                     ELSE db.some /\ db.ver = exp
\* nextVersion(): random start for a new record, +1 otherwise
NextVer(exp) == IF exp # Zero THEN <<exp[1], exp[2] + 1>>
                ELSE IF Versions = "incarnation" THEN <<creates + 1, 1>> ELSE <<1, 1>>

Init == /\ cache = [s \in Servers |-> None]
        /\ db = IF Legacy THEN Rec(<<0>>, Zero, 0) ELSE None
        /\ acked = IF Legacy THEN {0} ELSE {}
        /\ nxt = 1 /\ inflight = <<>>
        /\ deleted = FALSE /\ predel = {} /\ creates = 0 /\ marks = {} /\ incs = 0
        /\ objs = 0 /\ dead = {}

Send(s) ==
    /\ nxt <= MaxStep
    /\ Len(inflight) < (IF Concurrent THEN 2 ELSE 1)
    /\ inflight' = Append(inflight, ReadReq(s, nxt))
    /\ nxt' = nxt + 1
    /\ UNCHANGED <<cache, db, acked, deleted, predel, creates, marks, incs, objs, dead>>

Read(k) ==
    LET r    == inflight[k]
        c0   == cache[r.srv]
        dbv  == IF db.some THEN db.ver ELSE <<-1, -1>>
        stale == c0.some /\ c0.ver # Zero /\ c0.ver # dbv      \* refreshIfStale
        c1   == IF stale THEN db ELSE c0
        fresh == ~c1.some /\ ~db.some
        newInc == IF Markers THEN incs + 1 ELSE 0                  \* a new session's own life
        base == IF c1.some THEN c1 ELSE IF db.some THEN db ELSE Rec(<<>>, Zero, newInc)
        h    == IF InSeq(r.step, base.hist) THEN base.hist ELSE Append(base.hist, r.step)
    IN /\ r.phase = "read"
       \* a copy used from the cache keeps its object; a load or a fresh start is a new one
       /\ LET oid == IF c1.some THEN c1.oid ELSE IF Poison THEN objs + 1 ELSE 0
          IN /\ cache' = [cache EXCEPT ![r.srv] = Copy(h, base.ver, base.inc, oid)]
             /\ inflight' = Append(Rest(k), [r EXCEPT !.phase = "write", !.hist = h, !.ver = base.ver,
                                                       !.inc = base.inc, !.oid = oid])
             /\ objs' = IF ~c1.some /\ Poison THEN objs + 1 ELSE objs
       /\ incs' = IF fresh /\ Markers THEN incs + 1 ELSE incs
       /\ UNCHANGED <<db, acked, nxt, deleted, predel, creates, marks, dead>>

Write(k) ==
    LET r == inflight[k] IN
    /\ r.phase = "write"
    /\ IF r.oid \notin dead /\ Accepts(r.ver, r.inc)
       THEN LET rec == Rec(r.hist, NextVer(r.ver), r.inc)
            IN /\ db' = rec /\ cache' = [cache EXCEPT ![r.srv] = [rec EXCEPT !.oid = r.oid]]
               /\ acked' = acked \cup {r.step} /\ inflight' = Rest(k)
               /\ creates' = IF r.ver = Zero THEN creates + 1 ELSE creates
               /\ UNCHANGED dead
       ELSE /\ cache' = [cache EXCEPT ![r.srv] = None]               \* conflict
            /\ inflight' = Append(Rest(k), ReadReq(r.srv, r.step))   \* client resends
            /\ dead' = IF Poison THEN dead \cup {r.oid} ELSE dead
            /\ UNCHANGED <<db, acked, creates>>
    /\ UNCHANGED <<nxt, deleted, predel, marks, incs, objs>>

Evict(s) == /\ cache[s].some /\ cache' = [cache EXCEPT ![s] = None]
            /\ UNCHANGED <<db, acked, nxt, inflight, deleted, predel, creates, marks, incs, objs, dead>>

Delete(s) == /\ ~NoDel /\ ~deleted /\ db.some
             /\ db' = None /\ cache' = [cache EXCEPT ![s] = None]
             /\ deleted' = TRUE /\ predel' = acked /\ acked' = {}
             /\ marks' = IF Markers THEN marks \cup {db.inc} ELSE marks
             /\ UNCHANGED <<nxt, inflight, creates, incs, objs, dead>>

\* A marker may go once no copy of its incarnation is left: none cached, none
\* in flight. The keep window in the code (7 days, past SESSION_TTL) is the
\* assumption that makes this true by the time a marker is pruned.
Prune(i) == /\ i \in marks
            /\ \A s \in Servers : ~(cache[s].some /\ cache[s].inc = i)
            /\ \A k \in 1..Len(inflight) : ~(inflight[k].phase = "write" /\ inflight[k].inc = i)
            /\ marks' = marks \ {i}
            /\ UNCHANGED <<cache, db, acked, nxt, inflight, deleted, predel, creates, incs, objs, dead>>

Next == \/ \E s \in Servers : Send(s) \/ Evict(s) \/ Delete(s)
        \/ \E k \in 1..Len(inflight) : Read(k) \/ Write(k)
        \/ \E i \in marks : Prune(i)

Spec == Init /\ [][Next]_vars

StoredSteps == {db.hist[i] : i \in DOMAIN db.hist}
NoLostAckedStep     == acked \subseteq StoredSteps
DeletedStaysDeleted == deleted => predel \cap StoredSteps = {}
\* Expected to FAIL when Markers = TRUE: a session started again under a
\* deleted id can still be saved, so markers do not block a new life.
NoRestartAfterDelete == ~(deleted /\ db.some)
=============================================================================
