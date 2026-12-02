website (3 prompts, cap 20000 tokens)

| Engine | tok/s | 3 prompts wall | GPU energy | tokens/J | s / 10k tok | kJ / 10k tok | avg W | ok |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| llama-server | 73 | 573 s | 285 kJ | 0.146 | 137 | 68.3 | 497 | 3/3 |
| nekko | 182 | 219 s | 93 kJ | 0.427 | 55 | 23.4 | 425 | 3/3 |
| nekko-dflash2 | 251 | 148 s | 60 kJ | 0.618 | 40 | 16.2 | 409 | 3/3 |
| nekko-opt | 245 | 170 s | 69 kJ | 0.596 | 41 | 16.8 | 408 | 3/3 |
| basalt | 353 | 130 s | 67 kJ | 0.672 | 29 | 14.9 | 519 | 3/3 |
| flyx | 319 | 132 s | 66 kJ | 0.636 | 31 | 15.7 | 500 | 3/3 |
| flyx-dflash2 | 308 | 136 s | 76 kJ | 0.554 | 32 | 18.1 | 556 | 3/3 |
| flyx-dspine | 397 | 105 s | 57 kJ | 0.733 | 25 | 13.6 | 545 | 3/3 |

chat (3 prompts, cap 128 tokens)

| Engine | tok/s | 3 prompts wall | GPU energy | tokens/J | s / 10k tok | kJ / 10k tok | avg W | ok |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| llama-server | 75 | 5 s | 2 kJ | 0.154 | 148 | 64.8 | 438 | n/a |
| nekko | 143 | 3 s | 1 kJ | 0.31 | 94 | 32.2 | 343 | n/a |
| nekko-dflash2 | 129 | 3 s | 1 kJ | 0.315 | 93 | 31.7 | 340 | n/a |
| nekko-opt | 123 | 3 s | 1 kJ | 0.298 | 104 | 33.6 | 323 | n/a |
| basalt | 183 | 2 s | 1 kJ | 0.368 | 63 | 27.2 | 430 | n/a |
| flyx | 182 | 2 s | 1 kJ | 0.381 | 65 | 26.2 | 405 | n/a |
| flyx-dflash2 | 151 | 2 s | 1 kJ | 0.309 | 73 | 32.4 | 444 | n/a |
| flyx-dspine | 124 | 3 s | 1 kJ | 0.251 | 85 | 39.9 | 467 | n/a |
