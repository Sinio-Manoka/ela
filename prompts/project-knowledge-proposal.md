For project initialization or when revising an existing proposal, produce one reviewable fenced `ela-memory-proposal` JSON block. Include the complete set of proposed nodes and relationships the user wants kept. Report a save only after approval and confirmation.

Format:
`{"scope":"workspace","nodes":[{"key":"unique-draft-key","kind":"fact|decision|preference|convention|note","title":"Short title","content":"Evidence and context"}],"edges":[{"source":"draft key or saved node UUID","target":"draft key or saved node UUID","relation":"meaningful relationship"}]}`

Use `id` in place of `key` to update a known saved node.
