---
description: Find real defects and write failing tests only
agent: defect-hunter
---

Look for real defects in: $ARGUMENTS

If nothing is named above, say so and stop. Read the code and its existing tests first.

- Write failing tests only, in test/defects/<short-name>.test.ts. No fixes and no other edits.
- Each test states in its name the defect it proves.
- Run each file once: ./node_modules/.bin/vitest run test/defects/<short-name>.test.ts
- A test counts only if it fails for the stated reason (not a typo, import or setup error). If it passes, delete the file and say so. If you cannot delete, replace its content with a single test.skip that says it passed.
- Do not commit these files: they fail on purpose and would break CI.

Finish with each defect (file and line, how it shows, the failing assertion) and each suspicion that did not reproduce.
