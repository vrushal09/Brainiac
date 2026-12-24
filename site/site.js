// Shared by index.html and docs.html. Both pages still work without it.
{
  const REPO = 'vrushal09/Brainiac';
  const all = (selector) => document.querySelectorAll(selector);

  // Newest release, read from GitHub on every visit. If GitHub cannot be reached, the buttons keep
  // their plain link to the latest release page and the text stays general.
  fetch(`https://api.github.com/repos/${REPO}/releases/latest`)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`GitHub answered ${r.status}`))))
    .then((release) => {
      const file = release.assets.find((a) => a.name.endsWith('.exe'));
      if (!file?.browser_download_url.startsWith(`https://github.com/${REPO}/releases/download/`)) return;
      const facts = {
        version: release.tag_name.replace(/^v/, ''),
        date: new Date(release.published_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }),
        size: `${Math.round(file.size / 1e6)} MB`,
      };
      for (const a of all('[data-download]')) a.href = file.browser_download_url;
      for (const el of all('[data-release]')) el.textContent = facts[el.dataset.release];
      for (const el of all('[data-line]')) el.textContent = `Version ${facts.version}, ${facts.date}, ${facts.size}`;
      for (const el of all('[data-with-release]')) el.hidden = false;
      for (const el of all('[data-until-release]')) el.hidden = true;
    })
    .catch(() => {});

  // The header turns into a bar once the page moves, and on the home page the underline follows the section.
  const nav = document.getElementById('nav');
  const parts = [...nav.querySelectorAll('.links a[href^="#"]')].map((a) => [a, document.querySelector(a.hash)]);
  const follow = () => {
    nav.classList.toggle('stuck', scrollY > 12 || nav.classList.contains('open'));
    const here = parts.findLast(([, part]) => part.getBoundingClientRect().top < innerHeight * 0.4)?.[0];
    for (const [a] of parts) {
      if (a === here) a.setAttribute('aria-current', a.hash === '#top' ? 'page' : 'location');
      else a.removeAttribute('aria-current');
    }
  };
  addEventListener('scroll', follow, { passive: true });
  follow();

  // Phones and tablets: the links sit behind a menu button.
  const burger = document.getElementById('burger');
  const menu = (open) => {
    nav.classList.toggle('open', open);
    burger.setAttribute('aria-expanded', String(open));
    follow();
  };
  burger.addEventListener('click', () => menu(!nav.classList.contains('open')));
  document.getElementById('menu').addEventListener('click', (e) => { if (e.target.closest('a')) menu(false); });
  addEventListener('click', (e) => { if (!nav.contains(e.target)) menu(false); });
  addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !nav.classList.contains('open')) return;
    menu(false);
    burger.focus();
  });
  matchMedia('(min-width: 921px)').addEventListener('change', () => menu(false));

  // Drawings rest while they are off screen.
  const watcher = new IntersectionObserver((entries) => {
    for (const e of entries) e.target.classList.toggle('still', !e.isIntersecting);
  });
  for (const art of all('.art')) watcher.observe(art);

  // The flowing light behind the headers: one colour ramp, bent by slow waves, painted small and scaled up.
  const SHADER = `precision highp float;
    uniform vec2 size; uniform float time, down; uniform vec3 color[6]; uniform float stop[6];
    vec3 ramp(float s) {
      vec3 c = color[0];
      for (int i = 1; i < 6; i++) c = mix(c, color[i], smoothstep(stop[i - 1], stop[i], s));
      return c;
    }
    void main() {
      vec2 uv = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y) / size;
      vec2 q = uv * size / SCALE;
      float along = mix(uv.x + (uv.y - .5) * .1, uv.y - (uv.x - .5) * .12, down);
      float a = sin(q.x * 2.1 + time * .8 + 1.5 * sin(q.y * 1.7 - time * .5));
      float b = sin(q.y * 2.6 - time * .6 + 1.4 * sin(q.x * 1.6 + time * .45));
      float bend = mix(.05, .18, smoothstep(.35, .85, along)) * mix(1., .5, down);
      vec3 c = ramp(along + bend * (.6 * a + .4 * b));
      float fold = .5 + .5 * sin(q.x * 3. - q.y * 1.2 - time * .7 + 1.6 * a);
      c = mix(c, vec3(.88, .22, .46), .5 * fold * fold * smoothstep(.6, .95, along) * (1. - down));
      c = mix(c, vec3(1., .5, .65), .3 * (1. - fold) * smoothstep(.25, .55, along) * smoothstep(.8, .55, along) * (1. - down));
      float veil = .5 + .5 * sin(uv.x * 2.6 + uv.y * 5. - time * .75 + 1.3 * b);
      c = mix(c, vec3(1., .6, .73), .75 * veil * smoothstep(.6, .3, along) * down);
      gl_FragColor = vec4(c, 1.);
    }`;
  const RAMPS = {
    across: [['f3c9da', 0], ['ffdbe6', 0.24], ['ffb3c9', 0.45], ['e2507f', 0.64], ['6b0f34', 0.82], ['1c0510', 1]],
    down: [['f3c9da', 0], ['ffdbe6', 0.34], ['ff9dba', 0.54], ['c22d62', 0.74], ['6b0f34', 0.88], ['2a0414', 1]],
    pale: [['f3c9da', 0], ['ffdbe6', 0.3], ['ffc4d5', 0.5], ['ffabc3', 0.7], ['ff9dba', 0.9], ['ffb3c9', 1.1]],
  };
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const narrow = matchMedia('(max-width: 1080px)');
  const paint = (canvas) => {
    const gl = canvas.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'low-power' });
    if (!gl) return;
    const SCALE = 5; // one painted pixel for every 5 x 5 on screen
    const program = gl.createProgram();
    for (const [type, code] of [[gl.VERTEX_SHADER, 'attribute vec2 p; void main() { gl_Position = vec4(p, 0., 1.); }'], [gl.FRAGMENT_SHADER, SHADER.replace('SCALE', (700 / SCALE).toFixed(1))]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, code);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const corner = gl.getAttribLocation(program, 'p');
    gl.enableVertexAttribArray(corner);
    gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
    const at = (name) => gl.getUniformLocation(program, name);
    const hero = canvas.parentElement.classList.contains('hero');
    let frame = 0, seen = false, last = 6000;

    const draw = (now) => {
      last = now;
      gl.uniform1f(at('time'), now / 1000);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      canvas.classList.add('on');
    };
    const loop = (now) => { draw(now); frame = requestAnimationFrame(loop); };
    const run = () => {
      cancelAnimationFrame(frame);
      if (seen && !calm.matches) frame = requestAnimationFrame(loop);
    };
    const fit = () => {
      canvas.width = Math.max(2, Math.round(canvas.clientWidth / SCALE));
      canvas.height = Math.max(2, Math.round(canvas.clientHeight / SCALE));
      gl.viewport(0, 0, canvas.width, canvas.height);
      const colors = RAMPS[!narrow.matches ? 'across' : hero ? 'down' : 'pale'];
      gl.uniform2f(at('size'), canvas.width, canvas.height);
      gl.uniform1f(at('down'), narrow.matches ? 1 : 0);
      gl.uniform3fv(at('color'), colors.flatMap(([hex]) => [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)));
      gl.uniform1fv(at('stop'), colors.map(([, stop]) => stop));
      draw(last);
    };
    new ResizeObserver(fit).observe(canvas);
    new IntersectionObserver(([entry]) => { seen = entry.isIntersecting; run(); }).observe(canvas);
    calm.addEventListener('change', run);
    canvas.addEventListener('webglcontextlost', () => { cancelAnimationFrame(frame); canvas.classList.remove('on'); });
  };
  for (const canvas of all('.glow')) paint(canvas);

  // Docs: find a topic, mark the one being read, copy commands.
  const find = document.getElementById('find');
  if (find) {
    const sections = [...all('.prose section')];
    const linkOf = (s) => document.querySelector(`.toc a[href="#${s.id}"]`);
    find.addEventListener('input', () => {
      const words = find.value.toLowerCase().split(/\s+/).filter(Boolean);
      let shown = 0;
      for (const s of sections) {
        const hit = words.every((w) => s.textContent.toLowerCase().includes(w));
        s.hidden = linkOf(s).hidden = !hit;
        if (hit) shown += 1;
      }
      document.getElementById('none').hidden = shown > 0;
    });
    const mark = () => {
      const open = sections.filter((s) => !s.hidden);
      const atEnd = innerHeight + scrollY >= document.documentElement.scrollHeight - 4;
      const now = atEnd ? open.at(-1) : open.findLast((s) => s.getBoundingClientRect().top < 140) ?? open[0];
      for (const s of sections) linkOf(s).classList.toggle('on', s === now);
    };
    addEventListener('scroll', mark, { passive: true });
    mark();
    for (const pre of all('.prose pre')) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'copy';
      button.textContent = 'Copy';
      button.addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(pre.textContent); button.textContent = 'Copied'; }
        catch { button.textContent = 'Press Ctrl+C'; getSelection().selectAllChildren(pre); }
        setTimeout(() => { button.textContent = 'Copy'; }, 1600);
      });
      pre.parentElement.append(button);
    }
  }
}
