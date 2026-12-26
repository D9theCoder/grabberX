# The phone lost the PC until grabberX was opened again

- **Releases:** up to 1.2.26. Reported by the user.
- **Effect:** now and then the phone said that the PC can't be reached, although it was on. Only closing grabberX in the tray and opening it again helped.

## Cause

Three faults with the same look:

- **A dead connection was kept.** The phone holds one HTTP/2 connection to the PC. When the PC slept or the phone changed networks, nobody closed it.
  Every request went into it and was given up after 3 s, and giving up a request doesn't close its connection. The next one took the same
  one again. A restart of grabberX answered the old connection with a reset, which is why it helped.
- **The PC tried its port once.** With port 3211 taken for a moment at the start (`EADDRINUSE`, `EACCES` in the log), sharing stayed off until the next start.
- **Connections left behind counted as open.** The gateway turned a phone away that had 192 of them, and never noticed that they were dead.

## Why nothing caught it

Every test had a connection that works or one that is refused. None had one that is silent.

## Fix

- `PcConnections.kt`: a connection that doesn't answer a ping within 10 s is closed, for requests, pictures and transfers.
- `reachPc`: when the PC doesn't answer, the phone lets go of its connections, and asks once more if the PC answered a moment ago. A new network lets go of them too.
- `startMobileIfEnabled` tries again after 2, 5 and 15 s, and then every minute.
- The gateway asks quiet connections whether they are still there, and the oldest one gives way to a new one.

## Prevention

- `PcConnectionsTest.kt` (a PC that takes the connection and says nothing), `reach-pc.property`, `service.property`, and an example in `gateway.test`.
- A limit in time on a request isn't one on its connection. Whatever keeps connections needs a way to find out that one is dead.
- What is tried once at the start and can fail for a moment must be tried again.
