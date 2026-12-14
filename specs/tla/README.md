# TLA+ specs for the session store

Two TLA+ specs of how sessions are saved when two servers share one store. They were written for the
two-instance fix (versioned writes, deletion markers) and checked with TLC on Dec 13 2026.

- `SessionStore.tla` is the design: compare-and-swap on a version, reload on conflict, a tombstone
  on delete. Mode `today` is v3.1.x as shipped.
- `SessionStoreImpl.tla` follows the code on this branch: a random start version per new record (the
  "incarnation"), a deletion marker per deleted incarnation, and a copy that lost a race never
  saving again (`Poison`).

Both check two invariants over two servers, A and B:

- `NoLostAckedStep`: every step a client was told is saved is in the store.
- `DeletedStaysDeleted`: once a session is deleted, none of its old steps comes back.

`NoRestartAfterDelete` is expected to fail. Its counterexample shows that a client can still start a
new session under a deleted id.

## Run

TLC is not an npm dependency. Get `tla2tools.jar` from the tlaplus/tlaplus GitHub release v1.7.4.
That release publishes no checksum; the jar we ran had SHA-256
`936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88`.

```sh
cd specs/tla
java -XX:+UseParallelGC -Xmx3g -cp tla2tools.jar tlc2.TLC \
  -deadlock -workers 4 -cleanup -config SI_full4c.cfg SessionStoreImpl
```

`-deadlock` is needed because a finished run is a legal end state. Configs named `SS_*` go with
`SessionStore`, `SI_*` with `SessionStoreImpl`. The largest runs (`SI_full4c`, `SI_full4cL`) take a
minute or two on four cores.

## Results (TLC 1.7.4, Dec 13 2026)

"Two in flight" means a server may start a second step on a session before the first has saved.
"Legacy" starts from a record written by v3 (no version, incarnation 0).

### SessionStore.tla

| Config        | Mode  | Steps | Two in flight | Result                       | Distinct states |
| ------------- | ----- | ----- | ------------- | ---------------------------- | --------------- |
| SS_today_lost | today | 3     | no            | NoLostAckedStep violated     | stopped early   |
| SS_today_del  | today | 3     | no            | DeletedStaysDeleted violated | stopped early   |
| SS_fixed3     | fixed | 3     | no            | both hold                    | 140             |
| SS_fixed4     | fixed | 4     | no            | both hold                    | 287             |
| SS_fixed3c    | fixed | 3     | yes           | both hold                    | 1,408           |
| SS_fixed4c    | fixed | 4     | yes           | both hold                    | 7,386           |

### SessionStoreImpl.tla

| Config           | Markers | Poison | Steps | Two in flight  | Legacy | Result                                   | Distinct states |
| ---------------- | ------- | ------ | ----- | -------------- | ------ | ---------------------------------------- | --------------- |
| SI_counter3      | off     | off    | 3     | no             | no     | DeletedStaysDeleted violated (11 states) | stopped early   |
| SI_inc4          | off     | off    | 4     | no             | no     | both hold                                | 411             |
| SI_inc5          | off     | off    | 5     | no             | no     | both hold                                | 767             |
| SI_nodel4c       | off     | off    | 4     | yes, no delete | no     | both hold                                | 5,692           |
| SI_nodel5c       | off     | off    | 5     | yes, no delete | no     | both hold                                | 19,880          |
| SI_inc3c         | off     | off    | 3     | yes            | no     | DeletedStaysDeleted violated (8 states)  | stopped early   |
| SI_mark3c        | on      | off    | 3     | yes            | no     | DeletedStaysDeleted violated (13 states) | stopped early   |
| SI_mark4c        | on      | off    | 4     | yes            | no     | DeletedStaysDeleted violated (13 states) | stopped early   |
| SI_mark3cL       | on      | off    | 3     | yes            | yes    | both hold                                | 9,632           |
| SI_mark4cL       | on      | off    | 4     | yes            | yes    | both hold                                | 56,738          |
| SI_mark5         | on      | off    | 5     | no             | no     | both hold                                | 998             |
| SI_restart3c     | on      | off    | 3     | yes            | no     | NoRestartAfterDelete fails, as expected  | stopped early   |
| SI_full3c        | on      | on     | 3     | yes            | no     | both hold                                | 39,165          |
| SI_full4c        | on      | on     | 4     | yes            | no     | both hold                                | 879,165         |
| SI_full5         | on      | on     | 5     | no             | no     | both hold                                | 9,146           |
| SI_full3cL       | on      | on     | 3     | yes            | yes    | both hold                                | 63,166          |
| SI_full4cL       | on      | on     | 4     | yes            | yes    | both hold                                | 1,121,054       |
| SI_fullrestart3c | on      | on     | 3     | yes            | no     | NoRestartAfterDelete fails, as expected  | stopped early   |

What the failures found:

- `SI_counter3`: with a plain counter, a session deleted and started again takes version 1 again, so
  a server holding the old copy writes the old steps back. The random start version closes this.
- `SI_inc3c`: a new session with steps 1 and 2 in flight; step 1 saves, the session is deleted, then
  step 2 (which expected "no record") saves and brings step 1 back. The deletion marker closes this.
- `SI_mark3c`: with markers alone, server B makes a fresh copy for step 2 and starts step 3 on the
  same copy. Step 2 loses a race and is resent into A's copy, the session is deleted, then step 3's
  first save finds no record and no marker for B's copy and writes step 2 back. Marking a copy that
  lost a race as dead (`Poison`) closes this.

With `Markers = FALSE` and `Poison = FALSE`, `SessionStoreImpl` gives the same state counts as
before markers were added. Before markers, every finished run was also checked against a
hand-written Python model of the same spec, and the distinct-state counts matched exactly.

Not modelled: crashes in the middle of a write, the filesystem lock itself, and a fleet mixing v3
and v4 servers. The retention sweep (`deleteBatch`) deletes without leaving a marker; it only
removes sessions past their retention time, so a step still in flight for one is unlikely.
