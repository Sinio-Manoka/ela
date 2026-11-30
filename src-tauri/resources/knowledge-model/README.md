# Bundled knowledge embeddings

Ela embeds the three data assets below directly into its native binary. Search
loads them lazily on the CPU; it never downloads weights or starts a model server.
These are English static embeddings for retrieval, not a text-generation model.

- Model: [MinishLab Potion-8M](https://huggingface.co/minishlab/potion-base-8M)
- Pinned revision: `bf8b056651a2c21b8d2565580b8569da283cab23`
- License: MIT (publisher model-card metadata); publisher copyright and permission
  notice are preserved in `LICENSE` and included in the executable.
- Native library: [model2vec-rs](https://github.com/MinishLab/model2vec-rs), MIT.

| Asset | Bytes | SHA-256 |
| --- | ---: | --- |
| model.safetensors | 30236760 | f65d0f325faadc1e121c319e2faa41170d3fa07d8c89abd48ca5358d9a223de2 |
| tokenizer.json | 683666 | e67e803f624fb4d67dea1c730d06e1067e1b14d830e2c2202569e3ef0f70bb50 |
| config.json | 202 | 2a6ac0e9aaa356a68a5688070db78fc3a464fefe85d2f06a1905ce3718687553 |

Weights were verified against the publisher's LFS SHA-256. To restore an asset,
download `https://huggingface.co/minishlab/potion-base-8M/resolve/<revision>/<asset>`
using the revision above and verify its checksum. There is deliberately no
first-launch download or build-time network fetch.
