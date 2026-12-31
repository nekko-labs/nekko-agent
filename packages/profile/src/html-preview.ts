import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createReadStream } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, parse, relative } from 'node:path';
import { isServableHtml, phoneFilesSecret, type HtmlPreviewOptions } from '@nekko-agent/shared';

/**
 * Serves a local HTML page together with its folder, so a design that links
 * its own stylesheets, scripts, images and fonts renders as it would in a
 * browser (a `srcdoc` frame can load none of them).
 *
 * Each page gets its own unguessable path prefix, and only files under that
 * page's folder are served: no hidden files or folders, nothing that looks
 * like a secret, only web asset types, nothing reached through a link that
 * leaves the folder. A folder that is a disk root or the home folder is
 * refused outright. Every response carries a Content-Security-Policy that
 * keeps the page on this server unless its preview allowed the internet, and
 * then only `https:`/`wss:`, never another local service.
 *
 * The page is meant to be framed with `sandbox="allow-scripts"` (no
 * `allow-same-origin`): its origin is opaque, so it can read no cookie or
 * storage of the app that shows it, even on the same host. Files are
 * therefore sent with `Access-Control-Allow-Origin: *` (module scripts,
 * fonts and fetches from an opaque origin are CORS requests; the secret path
 * is the capability), and HTML gets a small in-memory `localStorage` stand-in,
 * since the real one throws in an opaque origin and would stop most scripts.
 */

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.jsx': 'text/javascript; charset=utf-8',
  '.tsx': 'text/javascript; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
};

/** Largest single file served. */
export const MAX_PREVIEW_FILE_BYTES = 50 * 1024 * 1024;
/** HTML larger than this is sent as it is, without the storage stand-in. */
const MAX_REWRITE_BYTES = 5 * 1024 * 1024;
/**
 * Pages kept servable at once; the oldest goes first. Frames release their page when they close, so this only
 * bounds a leak; a design canvas with many versions open stays well under it (#3210).
 */
export const MAX_SERVED_PAGES = 128;

const LOCAL_SOURCES = "'self' data: blob:";
const INTERNET_SOURCES = 'https:';

/** The policy every response of a page carries. */
export function previewPolicy(internet: boolean): string {
  const net = internet ? ` ${INTERNET_SOURCES}` : '';
  return [
    `default-src ${LOCAL_SOURCES}${net}`,
    `script-src ${LOCAL_SOURCES} 'unsafe-inline' 'unsafe-eval'${net}`,
    `style-src ${LOCAL_SOURCES} 'unsafe-inline'${net}`,
    `img-src ${LOCAL_SOURCES}${net}`,
    `font-src ${LOCAL_SOURCES}${net}`,
    `media-src ${LOCAL_SOURCES}${net}`,
    `connect-src ${LOCAL_SOURCES}${internet ? ` ${INTERNET_SOURCES} wss:` : ''}`,
    `frame-src ${LOCAL_SOURCES}${net}`,
    `worker-src ${LOCAL_SOURCES}`,
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'self'",
  ].join('; ');
}

/** Inserted first in every served page: storage that works in an opaque origin. */
export const STORAGE_SHIM = "<script>(()=>{const s=()=>{const m=new Map();return{get length(){return m.size},key:i=>[...m.keys()][i]??null,getItem:k=>m.has(String(k))?m.get(String(k)):null,setItem:(k,v)=>{m.set(String(k),String(v))},removeItem:k=>{m.delete(String(k))},clear:()=>m.clear()}};for(const n of['localStorage','sessionStorage']){try{void window[n]}catch{try{Object.defineProperty(window,n,{value:s(),configurable:true})}catch{}}}})()</script>";

// Only the press crosses the boundary. The canvas takes over as soon as it receives it.
const MIDDLE_PAN = `
  addEventListener('pointerdown', e => {
    if (!e.isTrusted || e.pointerType !== 'mouse' || e.button !== 1) return;
    e.preventDefault();
    e.stopPropagation();
    window.parent.postMessage({ nekkoPreview: 'pan', x: e.clientX, y: e.clientY }, '*');
  }, true);
  addEventListener('auxclick', e => {
    if (e.button !== 1) return;
    e.preventDefault();
    e.stopPropagation();
  }, true);
`;
/**
 * Inserted after the storage stand-in when the design canvas asked for it
 * (`controls`): the page answers its viewer, and only its viewer, over
 * `postMessage` with its scroll size and what is moving, and pauses or
 * resumes all of it (CSS animations and transitions, Web Animations,
 * `requestAnimationFrame` loops, video and audio). The design takes clicks and
 * hover itself, so the script also passes the canvas the gestures that move it:
 * a scroll the page has no scroll box for, any pinch or Ctrl/Cmd+scroll, and
 * Space held down (outside a field or button), middle-button drags, and
 * Ctrl/Cmd with Plus, Minus or 0 (the canvas zooms or fits the design).
 */
export const CONTROL_SHIM = `<script>(()=>{if(window.parent===window)return;const raf=window.requestAnimationFrame.bind(window),caf=window.cancelAnimationFrame.bind(window);let paused=false,frames=0,seq=0;const held=new Map(),playing=new Set();window.requestAnimationFrame=cb=>{frames++;if(!paused)return raf(cb);const id=-(++seq);held.set(id,cb);return id};window.cancelAnimationFrame=id=>{if(id<0)held.delete(id);else caf(id)};const anims=()=>{try{return document.getAnimations().filter(a=>a.playState==='running'||a.playState==='paused')}catch{return[]}};const media=()=>[...document.querySelectorAll('video,audio')];const tell=()=>{const d=document.documentElement,b=document.body;window.parent.postMessage({nekkoPreview:'state',animations:anims().length,media:media().length,frames,paused,width:Math.max(d.scrollWidth,b?b.scrollWidth:0),height:Math.max(d.scrollHeight,b?b.scrollHeight:0)},'*')};addEventListener('message',e=>{if(e.source!==window.parent||!e.data||typeof e.data.nekkoPreview!=='string')return;const c=e.data.nekkoPreview;if(c==='pause'&&!paused){paused=true;anims().forEach(a=>{try{a.pause()}catch{}});media().forEach(m=>{if(!m.paused){playing.add(m);m.pause()}})}else if(c==='play'&&paused){paused=false;anims().forEach(a=>{try{a.play()}catch{}});playing.forEach(m=>{m.play().catch(()=>{})});playing.clear();const q=[...held.values()];held.clear();q.forEach(cb=>raf(cb))}if(c==='targets'){aim=true;watch();targets()}else if(c==='untargets')aim=false;if(c==='pause'||c==='play'||c==='probe')tell()});let aim=false,aimT=0,mo=null;const CLICKY='a[href],button,input,select,textarea,summary,label[for],[role=button],[role=link],[role=tab],[role=checkbox],[role=switch],[role=menuitem],[onclick],[tabindex]:not([tabindex=\"-1\"]),[contenteditable=\"\"],[contenteditable=true]';const targets=()=>{const seen=new Set(),boxes=[];const add=el=>{if(seen.has(el)||boxes.length>=400)return;seen.add(el);const r=el.getBoundingClientRect();if(r.width>=1&&r.height>=1)boxes.push([r.left+(window.scrollX||0),r.top+(window.scrollY||0),r.width,r.height])};try{document.querySelectorAll(CLICKY).forEach(add);const all=document.body?document.body.getElementsByTagName('*'):[];for(let i=0;i<all.length&&i<4000&&boxes.length<400;i++){const el=all[i];if(seen.has(el))continue;const p=el.parentElement;if(window.getComputedStyle(el).cursor==='pointer'&&!(p&&window.getComputedStyle(p).cursor==='pointer'))add(el)}}catch{}window.parent.postMessage({nekkoPreview:'targets',boxes},'*')};const retarget=()=>{if(aim&&!aimT)aimT=setTimeout(()=>{aimT=0;if(aim)targets()},250)};const watch=()=>{if(mo)return;mo=new window.MutationObserver(retarget);mo.observe(document.documentElement,{subtree:true,childList:true,attributes:true});addEventListener('transitionend',retarget,true);addEventListener('resize',retarget)};addEventListener('load',tell);const room=(d,s,c,t,o)=>d!==0&&/(auto|scroll)/.test(o)&&s>c+1&&(d>0?t+c<s-1:t>0);const scrolls=(el,dx,dy)=>{for(;el&&el.nodeType===1&&el!==document.body&&el!==document.documentElement;el=el.parentElement){let st;try{st=window.getComputedStyle(el)}catch{continue}if(room(dy,el.scrollHeight,el.clientHeight,el.scrollTop,st.overflowY)||room(dx,el.scrollWidth,el.clientWidth,el.scrollLeft,st.overflowX))return true}return false};addEventListener('wheel',e=>{const zoom=!!(e.ctrlKey||e.metaKey);if(!zoom&&scrolls(e.target,e.deltaX,e.deltaY))return;e.preventDefault();const k=e.deltaMode===1?16:e.deltaMode===2?800:1;window.parent.postMessage({nekkoPreview:'wheel',dx:e.deltaX*k,dy:e.deltaY*k,x:e.clientX,y:e.clientY,zoom},'*')},{passive:false});let hand=false;const grab=down=>{if(down!==hand){hand=down;window.parent.postMessage({nekkoPreview:'hand',down},'*')}};const field=t=>!!t&&(t.isContentEditable||/^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(t.tagName||''));addEventListener('keydown',e=>{const z=(e.ctrlKey||e.metaKey)&&!e.altKey?(e.key==='+'||e.key==='='?'in':e.key==='-'||e.key==='_'?'out':e.key==='0'&&!e.shiftKey?'fit':''):'';if(z){e.preventDefault();window.parent.postMessage({nekkoPreview:'zoomKey',key:z},'*');return}if(e.code==='Space'&&!field(e.target)){e.preventDefault();grab(true)}});addEventListener('keyup',e=>{if(e.code==='Space')grab(false)});${MIDDLE_PAN}addEventListener('blur',()=>grab(false))})()</script>`;

/** The page with the stand-in (and `extra`) after its doctype (before it would force quirks mode). */
/**
 * The text editor a page served with `edit` gets: hovering a piece of text (an
 * element with no elements inside) outlines it, clicking it makes it editable
 * in place (the click does nothing else), and Enter or clicking away posts the
 * change up as `{ nekkoPreview: 'edit', tag, old, occurrence, text }`; Escape
 * puts the old text back. It reads and writes text only, and talks only to the
 * frame above it. The app decides whether and where the change goes in the file.
 */
export const EDIT_SHIM = "<script>(()=>{if(window.parent===window)return;const st=document.createElement('style');st.textContent='[data-nekko-edit-hover]{outline:2px dashed #854f6c!important;outline-offset:2px;cursor:text!important}[data-nekko-editing]{outline:2px solid #854f6c!important;outline-offset:2px}';const put=()=>{(document.head||document.documentElement).appendChild(st)};if(document.readyState==='loading')addEventListener('DOMContentLoaded',put);else put();const leaf=el=>!!el&&el.nodeType===1&&el.children.length===0&&!/^(script|style|textarea|input|select|option|title|html|head|body)$/i.test(el.tagName)&&(el.textContent||'').trim().length>0&&!!document.body&&document.body.contains(el);let hover=null,cur=null,old='',n=0;const unhover=()=>{if(hover){hover.removeAttribute('data-nekko-edit-hover');hover=null}};addEventListener('mouseover',e=>{const t=e.target;if(cur||t===hover)return;unhover();if(leaf(t)){hover=t;t.setAttribute('data-nekko-edit-hover','')}},true);addEventListener('mouseout',e=>{if(e.target===hover)unhover()},true);const occurrence=el=>{let i=0;for(const o of document.body.getElementsByTagName(el.tagName)){if(o===el)return i;if(o.children.length===0&&o.textContent===old)i++}return -1};const finish=keep=>{if(!cur)return;const el=cur;cur=null;el.removeAttribute('contenteditable');el.removeAttribute('data-nekko-editing');const text=el.textContent||'';if(!keep||text===old){el.textContent=old;return}window.parent.postMessage({nekkoPreview:'edit',tag:el.tagName.toLowerCase(),old,occurrence:n,text},'*')};addEventListener('click',e=>{const t=e.target;if(cur&&cur.contains(t))return;if(!leaf(t))return;e.preventDefault();e.stopPropagation();finish(true);unhover();old=t.textContent||'';cur=t;n=occurrence(t);t.setAttribute('data-nekko-editing','');t.setAttribute('contenteditable','plaintext-only');t.focus()},true);addEventListener('keydown',e=>{if(!cur)return;if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();finish(true)}else if(e.key==='Escape'){e.preventDefault();finish(false)}},true);addEventListener('focusout',e=>{if(cur&&e.target===cur)finish(true)},true)})()</script>";

export function withStorageShim(html: string, extra = ''): string {
  const shim = STORAGE_SHIM + extra;
  // A single forward scan (no backtracking regex): byte-order mark, then
  // whitespace and comments, then the doctype.
  let i = html.charCodeAt(0) === 0xfeff ? 1 : 0;
  const skipSpace = () => { while (i < html.length && /\s/.test(html[i])) i++; };
  skipSpace();
  while (html.startsWith('<!--', i)) {
    const end = html.indexOf('-->', i + 4);
    if (end < 0) return shim + html;
    i = end + 3;
    skipSpace();
  }
  if (html.slice(i, i + 9).toLowerCase() !== '<!doctype') return shim + html;
  const close = html.indexOf('>', i);
  if (close < 0) return shim + html;
  return html.slice(0, close + 1) + shim + html.slice(close + 1);
}

/** The path without separators at its end, by a plain scan. */
function trimSeparators(path: string): string {
  let end = path.length;
  while (end > 0 && (path[end - 1] === '/' || path[end - 1] === '\\')) end--;
  return path.slice(0, end);
}

/** The query that asks for a contained page itself, not its holder. */
const CONTAINED = 'nekko-contained';
/** Passes messages both ways, so the app talks to the page as if it framed it directly. */
const HOLDER_SCRIPT = "const f=document.querySelector('iframe');addEventListener('message',e=>{if(e.source===f.contentWindow)parent!==window&&parent.postMessage(e.data,'*');else if(e.source===parent)f.contentWindow.postMessage(e.data,'*')})";
const HOLDER_POLICY = `default-src 'none'; frame-src 'self'; style-src 'unsafe-inline'; script-src 'sha256-${createHash('sha256').update(HOLDER_SCRIPT).digest('base64')}'; base-uri 'none'; form-action 'none'`;
const holderPage = (entry: string) =>
  `<!doctype html><style>html,body{margin:0;height:100%;overflow:hidden}iframe{display:block;border:0;width:100%;height:100%}</style><iframe sandbox="allow-scripts allow-forms allow-modals" src="${entry}?${CONTAINED}"></iframe><script>${HOLDER_SCRIPT}</script>`;

export class HtmlPreviewRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HtmlPreviewRefusal';
  }
}

type Page = ({ folder: string } | { source: string }) & {
  /** The page's own file name, served inside the holder when contained. */
  entry: string;
  internet: boolean;
  controls: boolean;
  edit: boolean;
}

export interface HtmlPreviewServerOptions {
  /** Address to listen on. Default 127.0.0.1. */
  host?: string;
  /** Port to listen on. Default: any free one. */
  port?: number;
  /**
   * Frame each offline page inside a page of this server that may only show
   * this server's pages. For a host that can't stop a frame from leaving for
   * another address (a plain browser): a page's own policy doesn't cover that.
   */
  contain?: boolean;
  /** The home folder, refused as a page folder. Default `os.homedir()`. */
  home?: string;
}

export interface HtmlPreviewServe {
  id: string;
  port: number;
  /** `/<id>/<page>`: join it to the host the browser reaches. */
  path: string;
}

export interface HtmlPreviewServer {
  serve(file: string, options: HtmlPreviewOptions): Promise<HtmlPreviewServe>;
  release(id: string): void;
  close(): Promise<void>;
  /** True when this id is currently in the served-pages set (not yet released or evicted). */
  hasPage(id: string): boolean;
  /** True while this id is served with the internet allowed. */
  allowsInternet(id: string): boolean;
}

const inside = (root: string, target: string) => {
  const rel = relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};

const sameFolder = (a: string, b: string) =>
  process.platform === 'win32' || process.platform === 'darwin' ? a.toLowerCase() === b.toLowerCase() : a === b;

/** Why a relative path may not be served, or undefined when it may. */
function refusedPath(rel: string): string | undefined {
  const parts = rel.split(/[\\/]/);
  if (parts.some((p) => p.startsWith('.'))) return 'hidden';
  if (phoneFilesSecret(rel)) return 'secret';
  const ext = extname(rel).toLowerCase();
  if (!MIME[ext]) return 'type';
  return undefined;
}

export function createHtmlPreviewServer(options: HtmlPreviewServerOptions = {}): HtmlPreviewServer {
  const pages = new Map<string, Page>();
  let listening: Promise<{ server: Server; port: number }> | undefined;
  const home = options.home ?? homedir();

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const fail = (status: number) => {
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(status === 404 ? 'Not found' : status === 405 ? 'Method not allowed' : 'Refused');
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') return fail(405);
    const raw = (req.url ?? '/').split(/[?#]/)[0];
    const [, id, ...rest] = raw.split('/');
    const page = id ? pages.get(id) : undefined;
    if (!page) return fail(404);
    // A page being used is the newest: only the ones nobody asks for fall off the end (#4740).
    pages.delete(id as string);
    pages.set(id as string, page);
    const query = (req.url ?? '').split('#')[0].split('?')[1] ?? '';
    let parts: string[];
    try {
      parts = rest.map(decodeURIComponent);
    } catch {
      return fail(400);
    }
    // A decoded segment never carries a separator: `..%2F` must not climb out.
    if (parts.some((p) => p === '..' || p === '.' || /[\\/\0]/.test(p))) return fail(400);
    if (options.contain && !page.internet && parts.length === 1 && parts[0] === page.entry && query !== CONTAINED) {
      const body = holderPage(encodeURIComponent(page.entry));
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': HOLDER_POLICY,
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        'Content-Length': Buffer.byteLength(body),
      });
      res.end(req.method === 'HEAD' ? undefined : body);
      return;
    }
    if ('source' in page) {
      if (parts.length !== 1 || parts[0] !== page.entry) return fail(404);
      const body = withStorageShim(page.source);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; sandbox allow-scripts",
        'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
        'Content-Length': Buffer.byteLength(body),
      });
      res.end(req.method === 'HEAD' ? undefined : body);
      return;
    }
    let target = join(page.folder, ...parts);
    let real: string;
    try {
      real = await realpath(target);
      if ((await stat(real)).isDirectory()) {
        target = join(target, 'index.html');
        real = await realpath(target);
      }
    } catch {
      return fail(404);
    }
    if (!inside(page.folder, real)) return fail(403);
    const rel = relative(page.folder, real);
    if (refusedPath(rel)) return fail(403);
    let size: number;
    try {
      const info = await stat(real);
      if (!info.isFile()) return fail(404);
      size = info.size;
    } catch {
      return fail(404);
    }
    if (size > MAX_PREVIEW_FILE_BYTES) return fail(413);
    const type = MIME[extname(real).toLowerCase()];
    const headers: Record<string, string | number> = {
      'Content-Type': type,
      'Content-Security-Policy': previewPolicy(page.internet),
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Access-Control-Allow-Origin': '*',
      'Cross-Origin-Resource-Policy': 'cross-origin',
    };
    if (type.startsWith('text/html') && size <= MAX_REWRITE_BYTES) {
      let body: Buffer;
      try {
        body = Buffer.from(withStorageShim((await readFile(real)).toString('utf8'), (page.controls ? CONTROL_SHIM : '') + (page.edit ? EDIT_SHIM : '')), 'utf8');
      } catch {
        return fail(404);
      }
      res.writeHead(200, { ...headers, 'Content-Length': body.length });
      res.end(req.method === 'HEAD' ? undefined : body);
      return;
    }
    res.writeHead(200, { ...headers, 'Content-Length': size });
    if (req.method === 'HEAD') { res.end(); return; }
    const stream = createReadStream(real);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  };

  const listen = () => {
    listening ??= new Promise((resolve, reject) => {
      const server = createServer((req, res) => {
        handle(req, res).catch(() => { if (!res.headersSent) { res.writeHead(500); res.end(); } else res.destroy(); });
      });
      server.once('error', (e) => { listening = undefined; reject(e); });
      server.listen(options.port ?? 0, options.host ?? '127.0.0.1', () => {
        const address = server.address();
        if (!address || typeof address === 'string') { server.close(); listening = undefined; reject(new Error('Preview server has no port.')); return; }
        resolve({ server, port: address.port });
      });
    });
    return listening;
  };

  async function register(page: Page) {
    const { port } = await listen();
    const id = randomBytes(18).toString('base64url');
    pages.set(id, page);
    while (pages.size > MAX_SERVED_PAGES) pages.delete(pages.keys().next().value as string);
    return { id, port, path: `/${id}/${encodeURIComponent(page.entry)}` };
  }
  return {
    async serve(file, { internet, controls, edit, source }) {
      // These bytes may belong to another computer. Never resolve a viewer-side path for them.
      if (source !== undefined) {
        if (file !== '' || typeof source !== 'string' || !source || Buffer.byteLength(source) > MAX_REWRITE_BYTES) {
          throw new HtmlPreviewRefusal('This page needs a complete HTML copy up to 5 MB.');
        }
        return register({ source, entry: 'index.html', internet: false, controls: false, edit: false });
      }
      if (typeof file !== 'string' || !file || file.includes('\0')) throw new HtmlPreviewRefusal('Preview needs a file path.');
      if (!isServableHtml(file)) throw new HtmlPreviewRefusal('Only .html and .htm pages are served.');
      let real: string;
      try {
        real = await realpath(file);
        if (!(await stat(real)).isFile()) throw new Error('not a file');
      } catch {
        throw new HtmlPreviewRefusal('That page no longer exists.');
      }
      const folder = dirname(real);
      const root = parse(folder).root;
      let realHome = home;
      try { realHome = await realpath(home); } catch { /* keep as given */ }
      if (sameFolder(folder, root) || sameFolder(trimSeparators(folder), trimSeparators(realHome))) {
        throw new HtmlPreviewRefusal('Pages directly in a disk root or the home folder are not served; move it into a folder of its own.');
      }
      const why = refusedPath(basename(real));
      if (why) throw new HtmlPreviewRefusal(why === 'hidden' ? 'Hidden pages are not served.' : 'That page is not served.');
      return register({ folder, entry: basename(real), internet: internet === true, controls: controls === true, edit: edit === true });
    },
    release(id) {
      if (typeof id === 'string') pages.delete(id);
    },
    hasPage(id) {
      return typeof id === 'string' && pages.has(id);
    },
    allowsInternet(id) {
      return pages.get(id)?.internet === true;
    },
    async close() {
      pages.clear();
      const current = listening;
      listening = undefined;
      if (!current) return;
      const { server } = await current.catch(() => ({ server: undefined }));
      if (!server) return;
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1', '0.0.0.0']);

/**
 * Whether something accepts connections at the loopback address a reply linked
 * to (`http://localhost:5173/pricing`): a dev server the agent started that is
 * still running. Only loopback is ever probed; any other host, scheme or a
 * malformed address answers false without a connection. Nothing is sent, so a
 * page on the other end learns only that something connected.
 */
export function probeLoopbackLink(href: unknown, timeoutMs = 1200): Promise<boolean> {
  if (typeof href !== 'string') return Promise.resolve(false);
  let url: URL;
  try { url = new URL(href); } catch { return Promise.resolve(false); }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || !LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) return Promise.resolve(false);
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  const host = url.hostname === '0.0.0.0' ? 'localhost' : url.hostname.replace(/^\[|\]$/g, '');
  // `localhost` may be IPv4 or IPv6 depending on the server; either one counts.
  const hosts = host === 'localhost' ? ['127.0.0.1', '::1'] : [host];
  const tryHost = (h: string) => new Promise<boolean>((resolve) => {
    const socket = connect({ host: h, port });
    const done = (ok: boolean) => { socket.destroy(); resolve(ok); };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
  return Promise.all(hosts.map(tryHost)).then((r) => r.some(Boolean));
}
