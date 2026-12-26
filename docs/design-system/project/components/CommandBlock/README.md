# CommandBlock

The exact `gallery-dl` command the run will execute, under the Terminal command row and in History, with Copy.

- Most downloads are one command: photos and videos come in one pass. With more than one step there is a tab for each, such as "1 · images" and "2 · videos" when a setting counts files of one kind, or "stories".
- One flag per line, each line ending in a backtick so it pastes straight into PowerShell.
- Long values wrap inside the block so nothing is cut off; each flag still starts its own line, and Copy takes the unwrapped command.
- Values are `ink`, flags `ink-2`: the values are what change between runs.
- Never edit the command here. It is generated from the form, and the server rebuilds it before running.
- Copy reads "Copied" for 1.5 s, announced politely.
- Provide: `command` with an optional `label`, or `steps` ({ label, command }).
