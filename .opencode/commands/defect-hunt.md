---
description: Find real defects and write failing tests only
agent: defect-hunter
---

Look for real defects in: $ARGUMENTS

If nothing is named above, say so and stop. Read the code and its existing tests first.

- Write failing tests only, in test/defects/<short-name>.test.ts. No fixes and no other edits.
- Each test states in its name the defect it proves.
- Do not run them. A person reads each file first, then runs it. Check by reading that it would fail for the stated reason, not a typo, import or setup error.
- Do not commit these files: they fail on purpose and would break CI.

Finish with each defect (file and line, how it shows, the assertion that should fail), the command to run each file (./node_modules/.bin/vitest run test/defects/<short-name>.test.ts), and each suspicion you ruled out.
