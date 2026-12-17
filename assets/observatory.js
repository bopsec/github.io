(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const main = $('main');
  const sky = $('#sky');
  const area = $('.space');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const clamp = (x, min, max) => Math.min(max, Math.max(min, x));
  const scenes = [
    { name: 'Event Horizon', pitch: .16, roll: .274, color: '#ff9a5c', root: 55 },
    { name: 'Spiral Galaxy', pitch: .67, roll: .34, color: '#86baff', root: 73.42 },
    { name: 'Pulsar', pitch: .27, roll: .58, color: '#dc92ff', root: 65.41 }
  ];
  const settings = {gravity:1, speed:1, glow:1, zoom:1};
  const camera = {};
  let model = 0, time = 3, paused = motion.matches;
  let lastFrame = 0, raf = 0, transition = 1, quality = 1;
  let w, h, center, radius, renderer;
  const aim = {x:0, y:0};

  // A burst releases particles on different trajectories in a softened
  // Newtonian potential. Small symplectic steps keep close passes stable.
  const bodies = [];
  const vertices = new Float32Array(2400 * 5);
  let pulse = [0, 0, 10, 0];
  function burst(x, y) {
    if (paused) return;
    const px = (x / innerWidth - center[0])*w/radius;
    const py = (1 - y / innerHeight - center[1])*h/radius;
    pulse = [px, py, 0, 1];
    const r = Math.hypot(px,py);
    const speed = Math.sqrt(4.2*settings.gravity / (.17+r));
    const count = 400;
    if (bodies.length + count > 2400) bodies.splice(0,bodies.length + count - 2400);
    for (let i=0; i<count; i++) {
      const a = Math.random()*Math.PI*2, impulse = .31+Math.random()**2*2.4;
      const spin = speed * (.44+Math.random()*.55) / (.1+r);
      const vx = Math.cos(a)*impulse - py*spin;
      const vy = Math.sin(a)*impulse + px*spin;
      bodies.push({x:px, y:py, vx, vy, life:1.1+Math.random()*3.6, light:.36+Math.random()*2});
    }
    chime(y/innerHeight);
    requestDraw();
  }
  function advance(dt) {
    pulse[2] += dt;
    pulse[3] = Math.max(0,1-pulse[2]*.63)**2;
    const steps = Math.max(1,Math.ceil(dt*150));
    const step = dt/steps;
    let cursor = 0;
    for (let i=bodies.length-1; i>=0; i--) {
      const b = bodies[i];
      b.life -= dt;
      if (b.life<=0) {
        bodies[i] = bodies[bodies.length-1];
        bodies.pop();
        continue;
      }
      for (let j=0; j<steps; j++) {
        const distance = Math.sqrt(b.x*b.x+b.y*b.y+.055);
        const k = -4.2*settings.gravity*step/(distance**3);
        b.vx += k*b.x;
        b.vy += k*b.y;
        b.x += step*b.vx;
        b.y += step*b.vy;
      }
      vertices[cursor++] = b.x-.045*b.vx;
      vertices[cursor++] = b.y-.045*b.vy;
      vertices[cursor++] = b.x;
      vertices[cursor++] = b.y;
      vertices[cursor++] = b.light*Math.min(1,b.life);
    }
    return vertices.subarray(0,cursor);
  }

  function resetCamera() {
    const {pitch,roll} = scenes[model];
    Object.assign(camera, {pitch, roll, yaw:0, zoom:1, x:0, y:0});
    aim.x = aim.y = 0;
    time = 3;
    pulse = [0, 0, 10, 0];
    bodies.length = 0;
    change('zoom', 1);
  }

  function select(index) {
    if (!motion.matches) renderer.capture();
    model = (index+scenes.length)%scenes.length;
    const scene = scenes[model];
    transition = motion.matches ? 1 : 0;
    $('#scene').textContent = scene.name;
    $('#number').textContent = '0'+(model+1);
    main.style.setProperty('--progress',model);
    main.style.setProperty('--accent',scene.color);
    resetCamera();
    tune();
    requestDraw();
  }

  function setPaused(value) {
    paused = value;
    main.classList.toggle('paused',paused);
    $('#play').setAttribute('aria-label',paused ? 'Play' : 'Pause');
    $('#play').title = (paused ? 'Play' : 'Pause') + ' (Space)';
    lastFrame = 0;
    requestDraw();
  }

  function resize() {
    const dpr = Math.min(devicePixelRatio, 2, Math.sqrt(3000000/(innerWidth*innerHeight))) * quality;
    w = Math.max(1,Math.round(innerWidth*dpr));
    h = Math.max(1,Math.round(innerHeight*dpr));
    renderer.resize(w,h);
    requestDraw();
  }

  let samples = 0, duration = 0;
  function draw(now) {
    raf = 0;
    const delta = lastFrame ? Math.min(.08,Math.max(0,(now-lastFrame)/1000)) : 0;
    lastFrame = now;
    // Adapt before drawing, since resizing the canvas clears its contents.
    if (!paused && delta>0 && transition===1 && quality>.56) {
      duration += delta;
      if (++samples===30) {
        if (duration>1) {
          quality = Math.max(.56,quality*(duration>1.65 ? .69 : .83));
          resize();
        }
        duration = samples = 0;
      }
    }
    const dt = paused ? 0 : delta*settings.speed;
    time += dt * .68*Math.sqrt(settings.gravity);
    const ease = motion.matches || paused ? 1 : 1-Math.exp(-delta*9);
    camera.zoom += (settings.zoom-camera.zoom)*ease;
    camera.x += (aim.x-camera.x)*ease;
    camera.y += (aim.y-camera.y)*ease;
    transition = Math.min(1,transition+delta/.77);
    const portrait = w/h < .84;
    const scale = model===0 ? .198 : model===1 ? .201 : .218;
    radius = Math.min(h*scale,w*(model===0 ? .31 : .263))*camera.zoom;
    center = [portrait ? .5 : .515, portrait ? .526 : .508];
    const uniforms = {
      resolution:[w,h], center, radius, t:time, pulse, yaw:camera.yaw+camera.x*.036,
      pitch:clamp(camera.pitch+camera.y*.013,.023,1.54), roll:camera.roll+camera.x*.013
    };
    const trails = advance(dt);
    renderer.draw(model,uniforms,settings.glow,trails,transition);

    if (!paused || transition<1) requestDraw();
  }

  function requestDraw() {
    if (!raf && !document.hidden && !$('#projects').open) raf = requestAnimationFrame(draw);
  }

  function change(key, value) {
    const input = $('#'+key);
    input.value = Math.round(value*100);
    settings[key] = input.valueAsNumber/100;
    const text = key==='glow' ? input.value+'%' : settings[key].toFixed(2)+'×';
    $('output[for='+key+']').value = text;
    input.setAttribute('aria-valuetext',text);
    requestDraw();
  }
  for (const key of Object.keys(settings)) {
    const input = $('#'+key);
    input.addEventListener('input', () => change(key,input.valueAsNumber/100));
    change(key,1);
  }
  $('#reset').onclick = () => {
    for (const key of Object.keys(settings)) change(key,1);
    resetCamera();
  };
  $('#back').onclick = () => select(model-1);
  $('#next').onclick = () => select(model+1);
  $('#play').onclick = () => setPaused(!paused);
  motion.addEventListener('change', e => setPaused(e.matches));

  // Track one pointer for orbit and two for pinch zoom.
  const fingers = new Map();
  const separation = () => {
    const [a,b] = fingers.values();
    return Math.hypot(a.x-b.x,a.y-b.y);
  };
  function orbit(dx,dy) {
    camera.yaw -= dx*4.4;
    camera.roll += dx*1.42;
    camera.pitch = clamp(camera.pitch-dy*1.75,.025,1.53);
    requestDraw();
  }
  function hideHints() {
    $('.hint').style.opacity = 0;
  }
  area.addEventListener('pointerdown', e => {
    if (e.button!==0) return;
    area.setPointerCapture(e.pointerId);
    fingers.set(e.pointerId,{x:e.clientX,y:e.clientY,drag:false});
    if (fingers.size>1) for (const p of fingers.values()) p.drag = true;
  });
  area.addEventListener('pointermove', e => {
    const p = fingers.get(e.pointerId);
    if (!p) {
      if (!motion.matches && !paused && !fingers.size && e.pointerType==='mouse') {
        aim.x = e.clientX/innerWidth*2-1;
        aim.y = e.clientY/innerHeight*2-1;
      }
      return;
    }
    const dx = e.clientX-p.x, dy = e.clientY-p.y;
    if (!p.drag && Math.hypot(dx,dy)<4) return;
    const pinch = fingers.size===2;
    const before = pinch ? separation() : 0;
    p.x = e.clientX;
    p.y = e.clientY;
    p.drag = true;
    if (pinch && before>1) change('zoom',settings.zoom*separation()/before);
    else if (fingers.size===1) orbit(dx/innerWidth,dy/innerHeight);
    hideHints();
  });
  area.addEventListener('pointerup', e => {
    const p = fingers.get(e.pointerId);
    if (p && !p.drag && !paused) {
      burst(e.clientX,e.clientY);
      hideHints();
    }
    fingers.delete(e.pointerId);
  });
  area.addEventListener('lostpointercapture', e => fingers.delete(e.pointerId));
  area.addEventListener('wheel', e => {
    if (e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    const dy = e.deltaMode ? e.deltaY*22 : e.deltaY;
    change('zoom',settings.zoom*Math.exp(-dy*.0012));
    hideHints();
  }, {passive:false});
  if (matchMedia('(pointer: coarse)').matches) {
    $('.zoom').textContent = 'Pinch to zoom';
    $('.fire').textContent = 'Tap to burst';
  }

  document.querySelectorAll('[data-open]').forEach(button => {
    button.onclick = () => $('#'+button.dataset.open).showModal();
  });
  document.querySelectorAll('dialog').forEach(dialog => {
    dialog.querySelector('.close').onclick = () => dialog.close();
    dialog.addEventListener('click',e => {
      if (e.target!==dialog) return;
      const r = dialog.getBoundingClientRect();
      if (e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom) dialog.close();
    });
    dialog.addEventListener('close', () => {
      lastFrame = 0;
      requestDraw();
      reveal();
    });
  });

  let hideTimer;
  function reveal() {
    clearTimeout(hideTimer);
    main.classList.remove('immersed');
    if (main.classList.contains('expanded')) {
      hideTimer = setTimeout(() => {
        if (!$('dialog[open]') && !$('button:focus-visible, a:focus-visible')) main.classList.add('immersed');
      },2600);
    }
  }
  function expanded(value) {
    main.classList.toggle('expanded',value);
    const label = value ? 'Exit full screen' : 'Full screen';
    $('#expand').title = label+' (F)';
    $('#expand').setAttribute('aria-label',label);
    reveal();
  }
  async function fullscreen() {
    if (document.fullscreenElement) await document.exitFullscreen();
    else if (main.classList.contains('expanded')) expanded(false);
    else {
      // Browsers without the fullscreen API still get a control-free view.
      try { await main.requestFullscreen(); } catch { expanded(true); }
    }
  }
  $('#expand').onclick = fullscreen;
  document.addEventListener('fullscreenchange', () => expanded(!!document.fullscreenElement));
  ['pointermove','pointerdown','keydown','focusin'].forEach(type => document.addEventListener(type,reveal));

  document.addEventListener('keydown', e => {
    if ($('dialog[open]') || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key==='ArrowLeft') select(model-1);
    else if (e.key==='ArrowRight') select(model+1);
    else if (e.key==='ArrowUp') orbit(0,-.024);
    else if (e.key==='ArrowDown') orbit(0,.024);
    else if (e.key.toLowerCase()==='a') orbit(-.024,0);
    else if (e.key.toLowerCase()==='d') orbit(.024,0);
    else if (e.key==='+' || e.key==='=') change('zoom',settings.zoom+.1);
    else if (e.key==='-') change('zoom',settings.zoom-.1);
    else if (e.key.toLowerCase()==='f') fullscreen();
    else if (e.key==='Escape' && !document.fullscreenElement) expanded(false);
    else if (e.key===' ' && !e.target.closest('button,a')) setPaused(!paused);
    else if (e.key.toLowerCase()==='b') burst(innerWidth*.35,innerHeight*.5);
    else return;
    e.preventDefault();
  });

  // The soundscape is synthesized only after the sound button is pressed.
  let audio, mix, enabled = false, muteTimer;
  const voices = [];
  function initAudio() {
    audio = new AudioContext();
    mix = audio.createGain();
    mix.gain.value = 0;
    mix.connect(audio.destination);
    for (const [ratio,level] of [[1,.14],[1.008,.09],[1.5,.07],[2,.042],[3,.021],[4.004,.015],[6,.009]]) {
      const tone = audio.createOscillator(), gain = audio.createGain();
      const lfo = audio.createOscillator(), depth = audio.createGain();
      tone.frequency.value = scenes[model].root*ratio;
      lfo.frequency.value = .035+Math.random()*.09;
      gain.gain.value = level;
      depth.gain.value = level*.53;
      lfo.connect(depth).connect(gain.gain);
      tone.connect(gain).connect(mix);
      tone.start();
      lfo.start();
      voices.push({tone, ratio});
    }
  }
  function tune() {
    if (!audio) return;
    for (const {tone,ratio} of voices) {
      tone.frequency.setTargetAtTime(scenes[model].root*ratio,audio.currentTime,.23);
    }
    chime(.6);
  }
  function chime(y) {
    if (!enabled) return;
    const start = audio.currentTime;
    const pitch = scenes[model].root*[8,6,5,4,3,2][clamp(Math.floor(y*6),0,5)];
    for (const ratio of [1,1.501,2.002]) {
      const tone = audio.createOscillator(), g = audio.createGain();
      tone.frequency.value = pitch*ratio;
      g.gain.setValueAtTime(0,start);
      g.gain.linearRampToValueAtTime(.061/ratio,start+.058);
      g.gain.exponentialRampToValueAtTime(.0001,start+3.5);
      tone.connect(g).connect(mix);
      tone.start();
      tone.stop(start+3.6);
    }
  }
  $('#audio').onclick = async () => {
    if (!audio) initAudio();
    clearTimeout(muteTimer);
    enabled = !enabled;
    if (enabled) await audio.resume();
    else muteTimer = setTimeout(() => audio.suspend(),700);
    mix.gain.setTargetAtTime(enabled ? .62 : 0,audio.currentTime,enabled ? .46 : .085);
    $('#audio').setAttribute('aria-pressed',String(enabled));
    $('.sound-label').textContent = enabled ? 'Sound on' : 'Sound off';
  };
  if (!window.AudioContext) $('#audio').remove();

  // Without WebGL, use stills from the same renderer and keep the
  // interactive particles, gestures and zoom on a lightweight 2D canvas.
  function fallback() {
    const surface = document.createElement('canvas');
    sky.replaceWith(surface);
    const ctx = surface.getContext('2d');
    const images = scenes.map((_,i) => {
      const image = new Image();
      image.onload = requestDraw;
      image.src = 'assets/space-'+i+'.webp';
      return image;
    });
    const stars = Array.from({length:680},() => ({
      r:1.3+Math.random()*4.4, a:Math.random()*2*Math.PI,
      height: Math.random()-.5, light: Math.random()
    }));
    return {
      resize(w,h) { surface.width = w; surface.height = h; },
      capture() {},
      draw(i, u, glow, trails) {
        ctx.fillStyle = '#050508';
        ctx.fillRect(0,0,w,h);
        ctx.save();
        ctx.translate(center[0]*w,(1-center[1])*h);
        const image = images[i];
        if (image.naturalWidth) {
          ctx.save();
          ctx.rotate(scenes[i].roll-u.roll);
          // The fallback images use a shadow radius of 13.2% of image height.
          const size = radius/.132;
          ctx.globalAlpha = Math.min(1,.54+glow*.46);
          ctx.drawImage(image,-size*.75,-size*.5,size*1.5,size);
          if (glow>1) {
            ctx.globalCompositeOperation = 'lighter';
            ctx.globalAlpha = (glow-1)*.55;
            ctx.drawImage(image,-size*.75,-size*.5,size*1.5,size);
          }
          ctx.restore();
        }
        ctx.save();
        ctx.rotate(-u.roll);
        ctx.fillStyle = scenes[i].color;
        for (const star of stars) {
          const angle = star.a+time/(star.r**1.5)-u.yaw;
          const x = Math.cos(angle)*star.r;
          const y = Math.sin(angle)*Math.sin(u.pitch)*star.r+.6*star.height;
          if (i===0 && x*x+y*y<1) continue;
          ctx.globalAlpha = star.light*.8;
          ctx.fillRect(x*radius,y*radius,1.4,1.4);
        }
        ctx.restore();
        ctx.strokeStyle = scenes[i].color;
        ctx.globalCompositeOperation = 'lighter';
        for (let j=0; j<trails.length; j+=5) {
          ctx.globalAlpha = Math.min(1,trails[j+4]*.72);
          ctx.beginPath();
          ctx.moveTo(trails[j]*radius,-trails[j+1]*radius);
          ctx.lineTo(trails[j+2]*radius,-trails[j+3]*radius);
          ctx.stroke();
        }
        ctx.restore();
      }
    };
  }
  try {
    renderer = new Cosmos(sky);
    sky.addEventListener('webglcontextlost', () => {
      renderer = fallback();
      resize();
    }, {once:true});
  } catch (error) {
    console.warn('Using the 2D renderer.',error.message);
    renderer = fallback();
  }
  resetCamera();
  setPaused(paused);
  resize();
  window.addEventListener('resize',resize);
  document.addEventListener('visibilitychange', () => {
    if (audio && enabled) document.hidden ? audio.suspend() : audio.resume();
    lastFrame = 0;
    requestDraw();
  });
})();
