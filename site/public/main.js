// The landing page's mascot, pretend screen and install helpers.
(() => {
  const $ = (s) => document.querySelector(s);
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const touchy = matchMedia("(hover: none)").matches;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
  const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

  /* The hero mascot looks at your pointer, squints at the download button and blinks when clicked. */
  const heroEye = $("#heroEye");
  const heroPupil = heroEye.querySelector(".m-pupil");
  let px = 0, py = 0, looking = 0;
  addEventListener("pointermove", (e) => {
    px = e.clientX; py = e.clientY;
    if (!looking) looking = requestAnimationFrame(look);
  }, { passive: true });
  function look() {
    looking = 0;
    const r = heroEye.getBoundingClientRect();
    const dx = px - (r.left + r.width * 0.53), dy = py - (r.top + r.height * 0.47);
    const d = Math.hypot(dx, dy) || 1, reach = Math.min(1, d / 260);
    heroPupil.style.transform = `translate(${(dx / d) * 46 * reach}px, ${(dy / d) * 32 * reach}px)`;
  }
  function blink(eye) {
    eye.dataset.state = "blink";
    setTimeout(() => { if (eye.dataset.state === "blink") delete eye.dataset.state; }, 420);
  }
  const dl = $("#dl");
  dl.addEventListener("pointerenter", () => { heroEye.dataset.state = "squint"; });
  dl.addEventListener("pointerleave", () => { delete heroEye.dataset.state; });
  $("#heroWrap").addEventListener("click", () => blink(heroEye));

  /* The pretend screen. */
  const stage = $("#stage"), selEl = $("#sel"), sizeEl = $("#selSize"), hint = $("#hint"), hintText = $("#hintText");
  const tail = [...document.querySelectorAll("#tail i")], bubble = $("#bubble"), msgs = $("#msgs");
  const cursor = $("#cursor"), eye = $("#bubbleEye"), form = $("#compose"), ask = $("#ask"), send = $("#send");
  const FILE = $("#ic-file").innerHTML, CHECK = $("#ic-check").innerHTML, SEARCH = $("#ic-search").innerHTML, RUN = $("#ic-run").innerHTML;
  const HINT_DRAG = 'Drag to select<span class="sep"></span><kbd>Esc</kbd> to close';
  const HINT_YOURS = touchy ? "Your turn: tap the test, the code or the post" : "Your turn: drag over anything on this screen";

  const answers = {
    test: { chips: ["Looking at the selection"], blocks: [
      ["p", "This test fails because `applyCoupon` multiplies by `coupon.percent`, which is stored as `10`, not `0.1`. Divide by 100 on line 8:"],
      ["pre", "return total - total * (coupon.percent / 100);"],
      ["p", "Want me to make the change and run **npm test**?"],
    ] },
    code: { chips: ["Reading src/checkout.ts"], blocks: [
      ["p", "`applyCoupon` gets the cart total, fetches the coupon and takes it off."],
      ["p", "Line 8 is the bug. `couponLabel` on line 12 shows that `percent` is a whole number like `10`, so the discount needs `/ 100`."],
    ] },
    tweet: { chips: ["Looking at the selection", "Running uname -r"], blocks: [
      ["p", "That's OpenAI's Shirudo, an open-source Linux runtime. An agent writes eBPF controls that block an exploit on a running system, which buys time to test and roll out the real patch."],
      ["p", "Your kernel is **6.8** with eBPF turned on, so it would run here. Want me to try it in a throwaway container first?"],
    ] },
    chart: { chips: ["Looking at the selection"], blocks: [
      ["p", "Signups fell from about **410** on Wednesday to **145** on Thursday, then came back on Friday."],
      ["p", "A one-day drop that sharp usually means something broke, like the sign-up form. Want me to check what was deployed on Thursday?"],
    ] },
    any: { chips: ["Looking at the selection"], blocks: [
      ["p", "I can see the part you picked. Ask me anything about it."],
      ["p", "I can open files, run commands and fix things on your machine, and I ask before I run anything."],
    ] },
  };
  const REPLY = [["p", "On your computer, your own agent answers here. This page only plays a demo, so get Squint to ask for real."]];

  let run = 0;          // bumped to cancel whatever is playing
  let auto = true;      // the screen plays itself until someone takes over
  let started = false, visible = false;
  let sel = null, shown = null, nextScene = 1, drag = null;
  const cur = { x: 0, y: 0 };
  const order = ["test", "tweet", "chart", "code"];
  // The spots on screen now; a narrow screen hides the chart.
  const spots = () => order.filter((k) => stage.querySelector(`[data-spot="${k}"]`).getClientRects().length > 0);

  const box = () => stage.getBoundingClientRect();
  function spotRect(name, pad = 8) {
    const s = box(), r = stage.querySelector(`[data-spot="${name}"]`).getBoundingClientRect();
    const x = Math.max(8, r.left - s.left - pad), y = Math.max(34, r.top - s.top - pad);
    return { x, y, w: Math.min(s.width - 8, r.right - s.left + pad) - x, h: Math.min(s.height - 8, r.bottom - s.top + pad) - y };
  }
  function overlap(a, b) {
    const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    return w > 0 && h > 0 ? w * h : 0;
  }
  function kindFor(r) {
    let best = "any", score = 0;
    for (const k of spots()) {
      const s = spotRect(k, 0), o = overlap(r, s) / Math.min(r.w * r.h, s.w * s.h);
      if (o > score) { score = o; best = k; }
    }
    return score > 0.3 ? best : "any";
  }
  function spotAt(x, y) {
    return spots().find((k) => { const s = spotRect(k, 4); return x >= s.x && x <= s.x + s.w && y >= s.y && y <= s.y + s.h; });
  }

  function setSel(r) {
    sel = r;
    stage.classList.add("has-sel");
    Object.assign(selEl.style, { display: "block", left: r.x + "px", top: r.y + "px", width: r.w + "px", height: r.h + "px" });
    sizeEl.textContent = `${Math.round(r.w)} × ${Math.round(r.h)}`;
  }
  function clearSel() {
    sel = null; shown = null;
    selEl.style.display = "none";
    stage.classList.remove("has-sel", "dragging");
  }
  const hintOn = (html) => { hintText.innerHTML = html; hint.classList.remove("off"); };
  const hintOff = () => hint.classList.add("off");
  function moveCursor(x, y) { cur.x = x; cur.y = y; cursor.style.transform = `translate(${x}px, ${y}px)`; }

  function tween(ms, fn, my) {
    return new Promise((done) => {
      const t0 = performance.now();
      const step = (now) => {
        if (my !== run) return done(false);
        const t = Math.min(1, (now - t0) / ms);
        fn(1 - Math.pow(1 - t, 3));
        if (t < 1) requestAnimationFrame(step); else done(true);
      };
      requestAnimationFrame(step);
    });
  }

  /* Where the chat goes: right of the selection, else below, left or above, as in the app. */
  function place(r) {
    const s = box(), m = 16, gap = 46, W = Math.min(360, s.width - 2 * m), H0 = s.width >= 720 ? 420 : 340;
    const fitsX = (x) => x >= m && x + W <= s.width - m;
    const fitsY = (y, H) => y >= m && y + H <= s.height - m;
    const cx = (x) => clamp(x, m, s.width - W - m), cy = (y, H) => clamp(y, m, s.height - H - m);
    let H = H0;
    if (fitsX(r.x + r.w + gap)) return { x: r.x + r.w + gap, y: cy(r.y, H), w: W, h: H };
    if (fitsY(r.y + r.h + gap, H)) return { x: cx(r.x), y: r.y + r.h + gap, w: W, h: H };
    if (fitsX(r.x - gap - W)) return { x: r.x - gap - W, y: cy(r.y, H), w: W, h: H };
    if (fitsY(r.y - gap - H, H)) return { x: cx(r.x), y: r.y - gap - H, w: W, h: H };
    const below = s.height - m - (r.y + r.h + gap), above = r.y - gap - m;
    if (below >= above) { H = Math.max(240, below); return { x: cx(r.x), y: cy(r.y + r.h + gap, H), w: W, h: H }; }
    H = Math.max(240, above);
    return { x: cx(r.x), y: cy(r.y - gap - H, H), w: W, h: H };
  }
  function layBubble(r) {
    const b = place(r);
    Object.assign(bubble.style, { left: b.x + "px", top: b.y + "px", width: b.w + "px", height: b.h + "px" });
    // The thought dots run from the selection's nearest corner to the chat.
    const mx = b.x + b.w / 2, my = b.y + b.h / 2;
    const [ax, ay] = [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]]
      .sort((p, q) => Math.hypot(p[0] - mx, p[1] - my) - Math.hypot(q[0] - mx, q[1] - my))[0];
    const bx = clamp(ax, b.x, b.x + b.w), by = clamp(ay, b.y, b.y + b.h);
    const far = Math.hypot(bx - ax, by - ay) > 30;
    [[0.22, 14], [0.52, 10], [0.8, 7]].forEach(([t, size], i) => {
      Object.assign(tail[i].style, { left: ax + (bx - ax) * t + "px", top: ay + (by - ay) * t + "px", width: size + "px", height: size + "px", display: far ? "" : "none" });
    });
    bubble.style.transformOrigin = `${clamp(ax - b.x, 0, b.w)}px ${clamp(ay - b.y, 0, b.h)}px`;
  }

  async function openBubble(r, my) {
    layBubble(r);
    msgs.innerHTML = "";
    ask.value = ""; send.disabled = true;
    bubble.classList.remove("closing", "instant");
    if (reduce) { tail.forEach((d) => d.classList.add("on")); bubble.classList.add("open"); return; }
    for (const d of tail) { d.classList.add("on"); await sleep(40); if (my !== run) return; }
    bubble.classList.add("open");
  }
  function closeNow() {
    bubble.classList.remove("open", "closing", "instant");
    tail.forEach((d) => d.classList.remove("on"));
    delete eye.dataset.state;
  }
  async function closeBubble() {
    if (!bubble.classList.contains("open")) return closeNow();
    bubble.classList.remove("open", "instant");
    bubble.classList.add("closing");
    tail.forEach((d) => d.classList.remove("on"));
    delete eye.dataset.state;
    await sleep(reduce ? 0 : 150);
    bubble.classList.remove("closing");
  }

  function words(text) {
    return text.split(/(`[^`]+`|\*\*[^*]+\*\*)/).map((part) => {
      if (!part) return "";
      if (part[0] === "`") return `<code class="w">${esc(part.slice(1, -1))}</code>`;
      if (part.startsWith("**")) return `<b class="w">${esc(part.slice(2, -2))}</b>`;
      return part.split(/(\s+)/).map((t) => (!t || /^\s+$/.test(t) ? t : `<span class="w">${esc(t)}</span>`)).join("");
    }).join("");
  }
  function render(blocks) {
    const say = document.createElement("div");
    say.className = "say";
    say.innerHTML = blocks.map(([k, t]) => (k === "pre" ? `<pre class="w"><code>${esc(t)}</code></pre>` : `<p>${words(t)}</p>`)).join("");
    return say;
  }
  function keepInView(el) {
    const bottom = el.offsetTop + el.offsetHeight + 12;
    if (bottom > msgs.scrollTop + msgs.clientHeight) msgs.scrollTop = bottom - msgs.clientHeight;
  }
  async function stream(say, my) {
    for (const w of say.querySelectorAll(".w")) {
      if (my !== run) return false;
      w.classList.add("on");
      keepInView(w);
      if (!reduce) await sleep(w.tagName === "PRE" ? 180 : 32);
    }
    return true;
  }
  function chipFor(text, done) {
    const chip = document.createElement("div");
    chip.className = "chip";
    const icon = text.startsWith("Searching") ? SEARCH : text.startsWith("Running") ? RUN : FILE;
    chip.innerHTML = `${icon}<span>${esc(text)}</span>${done ? `<span class="ok">${CHECK}</span>` : '<span class="spin"></span>'}`;
    return chip;
  }
  async function respond(kind, my) {
    const a = answers[kind];
    shown = kind;
    eye.dataset.state = "thinking";
    for (const text of a.chips) {
      const chip = chipFor(text, false);
      msgs.append(chip);
      keepInView(chip);
      if (!reduce) await sleep(a.chips.length > 1 ? 700 : 900);
      if (my !== run) return;
      chip.querySelector(".spin").outerHTML = `<span class="ok">${CHECK}</span>`;
    }
    const say = render(a.blocks);
    msgs.append(say);
    if (await stream(say, my)) blink(eye);
  }
  /* Finishes whatever was half shown, so nothing is left invisible. */
  function settle() {
    msgs.querySelectorAll(".w:not(.on)").forEach((w) => w.classList.add("on"));
    msgs.querySelectorAll(".spin").forEach((s) => { s.outerHTML = `<span class="ok">${CHECK}</span>`; });
    delete eye.dataset.state;
  }

  /* The finished scene, drawn at once: what the page shows at rest. */
  function showInstant(kind) {
    const r = spotRect(kind);
    setSel(r);
    hintOff();
    layBubble(r);
    bubble.classList.remove("closing");
    bubble.classList.add("instant", "open");
    tail.forEach((d) => d.classList.add("on"));
    msgs.innerHTML = "";
    answers[kind].chips.forEach((text) => msgs.append(chipFor(text, true)));
    const say = render(answers[kind].blocks);
    say.querySelectorAll(".w").forEach((w) => w.classList.add("on"));
    msgs.append(say);
    shown = kind;
    requestAnimationFrame(() => requestAnimationFrame(() => bubble.classList.remove("instant")));
  }

  async function autoplay() {
    const my = ++run;
    await sleep(2400);
    while (my === run) {
      if (!visible) { await sleep(400); continue; }
      await closeBubble();
      if (my !== run) return;
      clearSel();
      hintOn(HINT_DRAG);
      await sleep(600);
      if (my !== run) return;
      const live = spots();
      let kind = order[nextScene++ % order.length];
      while (!live.includes(kind)) kind = order[nextScene++ % order.length];
      const r = spotRect(kind);
      cursor.classList.add("on");
      const fx = cur.x, fy = cur.y;
      if (!(await tween(700, (t) => moveCursor(fx + (r.x - fx) * t, fy + (r.y - fy) * t), my))) return;
      hintOff();
      stage.classList.add("dragging");
      const ok = await tween(950, (t) => {
        const w = Math.max(2, r.w * t), h = Math.max(2, r.h * t);
        setSel({ x: r.x, y: r.y, w, h });
        moveCursor(r.x + w, r.y + h);
      }, my);
      if (!ok) return;
      stage.classList.remove("dragging");
      await sleep(160);
      cursor.classList.remove("on");
      await openBubble(r, my);
      if (my !== run) return;
      await respond(kind, my);
      if (my !== run) return;
      await sleep(4200);
    }
  }

  function takeOver() {
    if (auto) { auto = false; cursor.classList.remove("on"); }
    run++;
    settle();
  }

  stage.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || bubble.contains(e.target)) return;
    const s = box();
    drag = { x0: e.clientX - s.left, y0: e.clientY - s.top, id: e.pointerId, mouse: e.pointerType === "mouse", moved: false };
    if (drag.mouse) { e.preventDefault(); stage.setPointerCapture(e.pointerId); }
  });
  stage.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id || !drag.mouse) return;
    const s = box(), x = clamp(e.clientX - s.left, 0, s.width), y = clamp(e.clientY - s.top, 0, s.height);
    if (!drag.moved) {
      if (Math.hypot(x - drag.x0, y - drag.y0) < 6) return;
      drag.moved = true;
      takeOver();
      closeNow();
      hintOff();
      stage.classList.add("dragging");
    }
    setSel({ x: Math.min(x, drag.x0), y: Math.min(y, drag.y0), w: Math.abs(x - drag.x0), h: Math.abs(y - drag.y0) });
  });
  stage.addEventListener("pointerup", async (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    stage.classList.remove("dragging");
    if (!d.moved) takeOver();
    const my = ++run;
    let r, kind;
    if (d.moved && sel && sel.w > 14 && sel.h > 14) {
      r = sel;
      kind = kindFor(r);
    } else {
      kind = spotAt(d.x0, d.y0);
      await closeBubble();
      if (my !== run) return;
      if (!kind) { clearSel(); hintOn(HINT_YOURS); return; }
      r = spotRect(kind);
      setSel(r);
    }
    hintOff();
    await openBubble(r, my);
    if (my === run) await respond(kind, my);
  });
  stage.addEventListener("pointercancel", () => { drag = null; stage.classList.remove("dragging"); });

  async function dismiss() {
    takeOver();
    await closeBubble();
    clearSel();
    hintOn(HINT_YOURS);
  }
  $("#closeBubble").addEventListener("click", dismiss);
  addEventListener("keydown", (e) => { if (e.key === "Escape" && visible && sel) dismiss(); });

  ask.addEventListener("focus", () => { if (auto) takeOver(); });
  ask.addEventListener("input", () => { send.disabled = !ask.value.trim(); });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = ask.value.trim();
    if (!text) return;
    takeOver();
    const my = ++run;
    ask.value = ""; send.disabled = true;
    const me = document.createElement("div");
    me.className = "me";
    me.textContent = text;
    msgs.append(me);
    keepInView(me);
    eye.dataset.state = "thinking";
    if (!reduce) await sleep(700);
    if (my !== run) return;
    const say = render(REPLY);
    msgs.append(say);
    if (await stream(say, my)) blink(eye);
  });

  function relayout() {
    if (drag) return;
    const kind = shown;
    run++;
    settle();
    if (kind) showInstant(kind); else { closeNow(); clearSel(); hintOn(auto ? HINT_DRAG : HINT_YOURS); }
    if (auto && started && !reduce) autoplay();
  }
  let resizeTimer = 0, lastWidth = stage.clientWidth;
  new ResizeObserver(() => {
    if (stage.clientWidth === lastWidth) return;
    lastWidth = stage.clientWidth;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(relayout, 150);
  }).observe(stage);

  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    if (visible && !started && auto && !reduce) { started = true; autoplay(); }
  }, { threshold: 0.35 }).observe(stage);

  moveCursor(box().width * 0.5, box().height - 70);
  showInstant("test");
  if (document.fonts) document.fonts.ready.then(() => { if (!started || !auto) relayout(); });

  /* The post comes from X's own embed, scaled to fit the window. */
  const POST_ID = "2124980590717911527";
  const xwin = $(".xwin"), xPage = $(".x-page"), xEmbed = $("#xEmbed"), xWait = $("#xWait");
  const fitPost = () => { xEmbed.style.transform = `scale(${(xPage.clientWidth - 2 * parseFloat(getComputedStyle(xPage).paddingLeft)) / 550})`; };
  const postFailed = () => { if (!xwin.classList.contains("loaded")) xWait.textContent = "On the live site, X shows the post here."; };
  const widgets = document.createElement("script");
  widgets.src = "https://platform.twitter.com/widgets.js";
  widgets.async = true;
  widgets.onerror = postFailed;
  widgets.onload = () => {
    const tw = window.twttr;
    if (!tw || !tw.widgets) return postFailed();
    tw.widgets.createTweet(POST_ID, xEmbed, { theme: "dark", dnt: true, conversation: "none", width: 550, align: "left" })
      .then((el) => { if (!el) return postFailed(); xwin.classList.add("loaded"); fitPost(); })
      .catch(postFailed);
  };
  document.head.append(widgets);
  setTimeout(postFailed, 10000);
  fitPost();
  new ResizeObserver(fitPost).observe(xPage);

  /* Copy the install command. */
  $("#copy").addEventListener("click", async () => {
    const label = $("#copy span"), code = $("#cmd");
    try {
      await navigator.clipboard.writeText(code.textContent);
      label.textContent = "Copied";
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      const s = getSelection();
      s.removeAllRanges();
      s.addRange(range);
      label.textContent = "Press Ctrl+C";
    }
    setTimeout(() => { label.textContent = "Copy"; }, 1800);
  });
})();

/* The download buttons start on v0.1.0 and move to the newest release once GitHub answers. */
(() => {
  fetch("https://api.github.com/repos/koshikraj/squint/releases/latest", { headers: { Accept: "application/vnd.github+json" } })
    .then((res) => (res.ok ? res.json() : null))
    .then((release) => {
      if (!release || !Array.isArray(release.assets)) return;
      const find = (ext) => release.assets.find((a) => a.name.endsWith(ext));
      const deb = find(".deb"), rpm = find(".rpm");
      if (deb) {
        document.querySelectorAll('[data-get="deb"]').forEach((a) => { a.href = deb.browser_download_url; });
        document.getElementById("cmd").textContent = `sudo apt install ./${deb.name}`;
      }
      if (rpm) document.querySelectorAll('[data-get="rpm"]').forEach((a) => { a.href = rpm.browser_download_url; });
      const version = String(release.tag_name || "").replace(/^v/, "");
      if (version) document.querySelectorAll("[data-version]").forEach((el) => { el.textContent = version; });
    })
    .catch(() => {});
})();
