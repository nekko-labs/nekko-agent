import React from 'react';
import { createRoot } from 'react-dom/client';
import { Markdown } from '../src/renderer/components/Markdown';
import '../src/renderer/styles.css';

const text = `For a **1 TB catalog**, here’s the estimated monthly bill in USD at published rates:

| Monthly downloads served | [Cloudflare R2 Standard](https://developers.cloudflare.com/r2/pricing/) | [Backblaze B2, direct to users](https://www.backblaze.com/cloud-storage/pricing) | [Amazon S3 Standard](https://aws.amazon.com/s3/pricing/) | [Google Cloud Storage](https://cloud.google.com/storage/pricing) |
| --- | ---: | ---: | ---: | ---: |
| 1 TB | $18.32 | ~$6.88 | $23.00 | $20.00 |
| 10 TB | $18.32 | ~$76.88 | $842.00 | $1,100.00 |
| 100 TB | $18.32 | ~$976.88 | $7,854.00 | $9,200.00 |

Compare these estimates with [the pricing guide](https://developers.cloudflare.com/r2/pricing/).`;
createRoot(document.getElementById('root')!).render(
  <main className="mx-auto max-w-4xl p-5" style={{ minHeight: '100vh', background: 'var(--win)' }}>
    <div className="msg-ai"><Markdown text={text} /></div>
  </main>,
);
