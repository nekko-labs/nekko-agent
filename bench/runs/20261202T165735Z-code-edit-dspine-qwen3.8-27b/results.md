code-edit (3 prompts, cap 8192 tokens)

| Engine | tok/s | 3 prompts wall | GPU energy | tokens/J | s / 10k tok | kJ / 10k tok | avg W | ok |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| llama-server | 73 | 148 s | 73 kJ | 0.145 | 140 | 69.0 | 492 | 2/3 |
| nekko | 755 | 18 s | 6 kJ | 1.643 | 17 | 6.1 | 357 | 2/3 |
| nekko-dflash2 | 765 | 17 s | 6 kJ | 1.74 | 16 | 5.7 | 350 | 2/3 |
| nekko-opt | failed: ConnectionResetError: [WinError 10054] An existing connection was forcibly closed by the remote host |||||||| 
| basalt | 952 | 12 s | 6 kJ | 1.734 | 11 | 5.8 | 504 | 2/3 |
| flyx | 844 | 16 s | 8 kJ | 1.283 | 15 | 7.8 | 522 | 2/3 |
| flyx-dflash2 | 835 | 16 s | 8 kJ | 1.269 | 15 | 7.9 | 528 | 2/3 |
| flyx-dspine | 841 | 16 s | 8 kJ | 1.283 | 15 | 7.8 | 520 | 2/3 |
