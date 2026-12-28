import { createHash } from "node:crypto";

/** The CSP source that lets one inline script run, and no other. */
export const scriptSource = (script: string) => `'sha256-${createHash("sha256").update(script).digest("base64")}'`;

/**
 * What moves on the signup pages: the website's dot wave (pixelwave.js) behind
 * the page and on the card, the card tilting under a mouse, and the share
 * panel. Everything reads without it. It never sends anything: the shared
 * picture is drawn in the browser, and the link is the public beta page, never
 * this page's own address, which holds a private token.
 */
export const PAGE_SCRIPT = `(() => {
  const $ = (s, el) => (el || document).querySelector(s);
  const dark = matchMedia("(prefers-color-scheme: dark)");
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const swell = (x, y, t, w, h) => Math.max(0, Math.sin(x / w - t * 1.4 + Math.sin(y / h + t * 0.5) * 1.6)) ** 3;
  const dots = (ctx, w, h, t, card) => {
    const cell = card ? 7 : 9;
    for (let y = 0; y < h; y += cell) for (let x = 0; x < w; x += cell) {
      const a = card ? swell(x, y, t, 60, 80) * 0.3 : swell(x, y, t, 110, 150) * 0.34;
      if (a < 0.025) continue;
      const s = a > 0.18 ? 3 : 2, k = x / w;
      const c = card ? [240, 205, 226] : dark.matches ? [192 - 59 * k, 132 - 53 * k, 181 - 73 * k] : [90 + 102 * k, 35 + 97 * k, 82 + 99 * k];
      ctx.fillStyle = "rgba(" + c.map(Math.round).join() + "," + a.toFixed(3) + ")";
      ctx.fillRect(Math.round(x + (cell - s) / 2), Math.round(y + (cell - s) / 2), s, s);
    }
  };
  const canvases = [...document.querySelectorAll("canvas[data-wave]")];
  const draw = (t) => canvases.forEach((c) => {
    const w = c.clientWidth, h = c.clientHeight, dpr = Math.min(devicePixelRatio || 1, 2);
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    const ctx = c.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    dots(ctx, w, h, t, c.dataset.wave === "card");
  });
  let t = 2, last = 0;
  draw(t);
  addEventListener("resize", () => draw(t));
  dark.addEventListener("change", () => draw(t));
  const loop = (now) => {
    if (!still.matches) requestAnimationFrame(loop);
    if (now - last < 50) return;
    t += Math.min(0.1, (now - last) / 1000) * 0.72;
    last = now;
    draw(t);
  };
  const start = () => { if (!still.matches) requestAnimationFrame(loop); };
  still.addEventListener("change", start);
  start();

  const stage = $(".stage");
  if (!stage) return;
  const tilt = $(".tilt", stage);
  stage.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse" || still.matches) return;
    const b = stage.getBoundingClientRect(), x = (e.clientX - b.left) / b.width, y = (e.clientY - b.top) / b.height;
    tilt.style.setProperty("--mx", x * 100 + "%");
    tilt.style.setProperty("--my", y * 100 + "%");
    tilt.style.transform = "rotateY(" + (x - 0.5) * 14 + "deg) rotateX(" + (0.5 - y) * 12 + "deg)";
  });
  stage.addEventListener("pointerleave", () => { tilt.style.transform = ""; tilt.style.removeProperty("--mx"); tilt.style.removeProperty("--my"); });

  const open = $("[data-share]"), panel = $("dialog");
  if (!open || !panel || !panel.showModal) return;
  open.hidden = false;
  const picture = $("canvas", panel), toggle = $("[role=switch]", panel), say = $("[role=status]", panel);
  const go = $("[data-go]", panel), save = $("[data-save]", panel), link = panel.dataset.link;
  const text = (s) => $(s, stage) ? $(s, stage).textContent : "";
  const phone = !!navigator.share && matchMedia("(pointer: coarse)").matches;
  go.textContent = phone ? "Share" : "Copy link";
  let file = null, job = 0;
  const glow = (ctx, x, y, rx, ry, color) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(rx, ry);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    g.addColorStop(0, color);
    g.addColorStop(1, color + "00");
    ctx.fillStyle = g;
    ctx.fillRect(-3, -3, 6, 6);
    ctx.restore();
  };
  const slope = (ctx, stops) => {
    const g = ctx.createLinearGradient(40, -40, 390, 311);
    stops.forEach(([at, color]) => g.addColorStop(at, color));
    return g;
  };
  const paint = async () => {
    const mine = ++job;
    file = null;
    await Promise.all(["600 23px Geist", "500 19px Geist", "400 15px Geist", "600 30px 'Inter Tight'"].map((f) => document.fonts.load(f).catch(() => {})));
    if (mine !== job) return;
    const ctx = picture.getContext("2d");
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#fbf6f8";
    ctx.fillRect(0, 0, 1200, 630);
    glow(ctx, 40, 0, 520, 420, "#c9afc4");
    glow(ctx, 1200, 380, 460, 420, "#cdb8ca");
    ctx.setTransform(1.5, 0, 0, 1.5, 277.5, 74);
    ctx.save();
    ctx.shadowColor = "rgba(25,0,25,0.4)";
    ctx.shadowBlur = 70;
    ctx.shadowOffsetY = 36;
    ctx.fillStyle = slope(ctx, [[0, "#d9a9cd"], [0.22, "#7d3f73"], [0.5, "#3a1438"], [0.78, "#5e2a57"], [1, "#c48fb8"]]);
    ctx.beginPath();
    ctx.roundRect(0, 0, 430, 271, 20);
    ctx.fill();
    ctx.restore();
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(1.5, 1.5, 427, 268, 18.5);
    ctx.clip();
    ctx.fillStyle = slope(ctx, [[0, "#6a2c61"], [0.48, "#3a1438"], [1, "#190019"]]);
    ctx.fillRect(0, 0, 430, 271);
    glow(ctx, 95, 0, 300, 240, "#7d4273");
    dots(ctx, 430, 271, 2, true);
    ctx.restore();
    ctx.fillStyle = "#ffffff";
    ctx.font = "600 23px Geist, sans-serif";
    ctx.fillText(text(".name"), 28, 48);
    if (toggle && toggle.getAttribute("aria-checked") === "true") {
      ctx.font = "500 19px Geist, sans-serif";
      if ("letterSpacing" in ctx) ctx.letterSpacing = "1.9px";
      ctx.fillText(text(".number"), 28, 212);
      if ("letterSpacing" in ctx) ctx.letterSpacing = "0px";
    }
    ctx.fillStyle = "#ecd9e6";
    ctx.font = "400 15px Geist, sans-serif";
    ctx.fillText(text(".joined"), 28, 239);
    ctx.translate(322, 171);
    ctx.scale(84 / 32, 84 / 32);
    ctx.strokeStyle = ctx.fillStyle = "#ffffff";
    ctx.lineWidth = 2;
    ctx.stroke(new Path2D($(".head", stage).getAttribute("d")));
    ctx.fill(new Path2D($(".eyes", stage).getAttribute("d")));
    ctx.fillStyle = "#a9659c";
    ctx.fill(new Path2D($(".nose", stage).getAttribute("d")));
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#5d5970";
    ctx.font = "600 30px 'Inter Tight', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("nekkoagent.com", 600, 578);
    ctx.textAlign = "start";
    picture.toBlob((blob) => { if (blob && mine === job) file = new File([blob], "nekko-agent-beta.png", { type: "image/png" }); }, "image/png");
  };
  open.addEventListener("click", () => { say.textContent = ""; panel.showModal(); paint(); });
  $("[data-close]", panel).addEventListener("click", () => panel.close());
  panel.addEventListener("click", (e) => { if (e.target === panel) panel.close(); });
  if (toggle) toggle.addEventListener("click", () => {
    toggle.setAttribute("aria-checked", String(toggle.getAttribute("aria-checked") !== "true"));
    paint();
  });
  go.addEventListener("click", async () => {
    if (phone) {
      const both = { files: file ? [file] : [], url: link };
      try { await navigator.share(file && navigator.canShare && navigator.canShare(both) ? both : { url: link }); }
      catch (e) { if (e.name !== "AbortError") say.textContent = "That didn't open. The link is " + link; }
      return;
    }
    try { await navigator.clipboard.writeText(link); say.textContent = "Link copied."; }
    catch { say.textContent = "Copy this link: " + link; }
  });
  save.addEventListener("click", () => {
    if (!file) { say.textContent = "The picture is still being made. Try again in a moment."; return; }
    const url = URL.createObjectURL(file), a = document.createElement("a");
    a.href = url;
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    say.textContent = "Saving the picture.";
  });
})();`;
export const PAGE_SCRIPT_SOURCE = scriptSource(PAGE_SCRIPT);

/**
 * Presses the confirm page's button once a person is looking at it: a visible
 * tab, not a prerendered or automated one. The button shows if that takes over
 * 4 seconds.
 */
export const AUTO_SUBMIT = `(() => {
  const form = document.querySelector("form"), button = form.querySelector("button");
  if (navigator.webdriver) return;
  button.hidden = true;
  setTimeout(() => { button.hidden = false; }, 4000);
  let sent = false;
  const go = () => {
    if (sent || document.prerendering || document.visibilityState !== "visible") return;
    sent = true;
    form.submit();
  };
  document.addEventListener("visibilitychange", go);
  document.addEventListener("prerenderingchange", go);
  go();
})();`;
export const AUTO_SUBMIT_SOURCE = scriptSource(AUTO_SUBMIT);
