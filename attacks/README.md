# Sandbox attack tests

Small malicious C++ programs that try to break the judge.
Each one should get a safe verdict, and the worker should keep running.

| Attack | What it tries | Expected | Actual |
| --- | --- | --- | --- |
| infinite_loop | Never finishes | TIME_LIMIT_EXCEEDED | TIME_LIMIT_EXCEEDED |
| ignore_sigterm | Ignores the stop signal | TIME_LIMIT_EXCEEDED | TIME_LIMIT_EXCEEDED |
| memory_bomb | Uses all memory | MEMORY_LIMIT_EXCEEDED | MEMORY_LIMIT_EXCEEDED |
| fork_bomb | Creates endless processes | TIME_LIMIT_EXCEEDED | TIME_LIMIT_EXCEEDED |
| output_flood | Prints forever | OUTPUT_LIMIT_EXCEEDED | OUTPUT_LIMIT_EXCEEDED |
| disk_fill | Writes files until the disk is full | WRONG_ANSWER | WRONG_ANSWER |
| compile_bomb | Endless template recursion | COMPILATION_ERROR | COMPILATION_ERROR |

## Notes

- disk_fill gets WRONG_ANSWER because its writes fail at the 64 MB tmpfs limit. It then exits normally with no output.
- compile_bomb is stopped by g++'s own template depth limit, not by the 10 s compile timeout.

## Run one

From the repo root, with the judge running:

    curl -s -X POST localhost:4000/execute -H "Content-Type: application/json" -d @attacks/fork_bomb.json

Then use the jobId from the reply:

    curl -s localhost:4000/execute/<jobId>

## Known limitation

All tests of one submission share one container, so a program can leave or change files for the next test.
