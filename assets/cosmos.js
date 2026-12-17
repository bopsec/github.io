// All distances in the lens table are in units of the apparent shadow radius.
class Cosmos {
  constructor(canvas) {
    const gl = this.gl = canvas.getContext('webgl2', {
      antialias: false, alpha: false, depth: false, powerPreference: 'high-performance'
    });
    if (!gl) throw new Error('WebGL 2 unavailable');
    const texture = (w, h, data, wrap, format = gl.RGBA8) => {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, format, w, h, 0,
        format === gl.RG8 ? gl.RG : gl.RGBA, gl.UNSIGNED_BYTE, data);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
      return tex;
    };
    this.target = (w, h, tile = false) => {
      const tex = texture(w, h, null, tile ? gl.REPEAT : gl.CLAMP_TO_EDGE);
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      return { w, h, tex, fb };
    };

    // Integrate the Schwarzschild orbit equation for a fan of light rays.
    // Tabulating inverse radius vs. impact parameter and angle lets the GPU
    // look up successive crossings of the disk without tracing every frame.
    const width = 4096, height = 512, step = 7 / (height - 1);
    // Pack 16 bits into two linearly filterable channels.
    const packed = new Uint8Array(width * height * 2);
    const acceleration = u => u * (u / Math.sqrt(3) - 1);
    for (let x = 0; x < width; x++) {
      let u = 0, v = width / (8 * (x + .5));
      for (let y = 1; y < height; y++) {
        v += step * .5 * acceleration(u);
        u += step * v;
        v += step * .5 * acceleration(u);
        // Once captured, leave the ray inside the horizon.
        if (u > 2.6) { u = 2.6; v = -step * .5 * acceleration(u); }
        if (u < 0) break;
        const value = Math.round(u * 24000);
        const offset = (y * width + x) * 2;
        packed[offset] = value >> 8;
        packed[offset+1] = value & 255;
      }
    }
    this.lens = texture(width, height, packed, gl.CLAMP_TO_EDGE, gl.RG8);

    let seed = 79333;
    const random = () => (seed = Math.imul(1664525, seed) + 1013904223 >>> 0) / 4294967296;
    const data = new Uint8Array(256 * 256 * 4);
    for (let i = 0; i < data.length; i++) data[i] = 256 * random();
    const noise = texture(256, 256, data, gl.REPEAT);
    const vertex = `#version 300 es
      out vec2 uv;
      void main() {
        uv = vec2(gl_VertexID == 1 ? 2. : 0., gl_VertexID == 2 ? 2. : 0.);
        gl_Position = vec4(uv * 2. - 1., 0., 1.);
      }`;
    const header = `#version 300 es
      precision highp float;
      in vec2 uv;
      out vec4 frag;
      const float PI = 3.14159265;
      const float TAU = 6.28318531;
      mat2 rotate(float a) {
        float c = cos(a), s = sin(a);
        return mat2(c, s, -s, c);
      }
      float sq(float a) { return a * a; }
      float saturate(float a) { return clamp(a, 0., 1.); }
      float fall(float a, float b, float v) { return 1. - smoothstep(a, b, v); }
    `;
    const shader = (type, text) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, text);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const program = (fragment, vert = vertex) => {
      const p = gl.createProgram();
      gl.attachShader(p, shader(gl.VERTEX_SHADER, vert));
      gl.attachShader(p, shader(gl.FRAGMENT_SHADER, header + fragment));
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
      const locations = new Map();
      const loc = name => {
        if (!locations.has(name)) locations.set(name, gl.getUniformLocation(p, name));
        return locations.get(name);
      };
      return (target, textures, values = {}, count = 3, mode = gl.TRIANGLES, instances = 0) => {
        gl.useProgram(p);
        gl.bindFramebuffer(gl.FRAMEBUFFER, target.fb);
        gl.viewport(0, 0, target.w, target.h);
        let n = 0;
        for (const key in textures) {
          gl.activeTexture(gl.TEXTURE0 + n);
          gl.bindTexture(gl.TEXTURE_2D, textures[key]);
          gl.uniform1i(loc(key), n++);
        }
        for (const key in values) {
          const v = values[key];
          if (typeof v === 'number') gl.uniform1f(loc(key), v);
          else gl['uniform' + v.length + 'fv'](loc(key), v);
        }
        if (instances) gl.drawArraysInstanced(mode, 0, count, instances);
        else gl.drawArrays(mode, 0, count);
      };
    };

    // Bake tileable, multi-scale turbulence and a distant star field once.
    const turbulence = `
      uniform sampler2D noise;
      vec4 fbm(vec2 p, float size) {
        vec4 c = vec4(0.);
        float w = .43;
        for (int i = 0; i < 9; i++) {
          vec2 f = fract(p);
          vec2 id = mod(floor(p), size);
          vec2 next = mod(id + 1., size);
          f = f*f*(3.-2.*f);
          vec4 a = texelFetch(noise, ivec2(mod(id, 256.)), 0);
          vec4 b = texelFetch(noise, ivec2(mod(vec2(next.x,id.y),256.)),0);
          vec4 d = texelFetch(noise, ivec2(mod(vec2(id.x,next.y),256.)),0);
          vec4 e = texelFetch(noise, ivec2(mod(next,256.)),0);
          c += w * mix(mix(a,b,f.x),mix(d,e,f.x),f.y);
          w *= .58;
          p *= 2.;
          size *= 2.;
        }
        return c;
      }
    `;
    const bake = (w, h, fragment) => {
      const tile = this.target(w, h, true);
      program(turbulence + fragment)(tile, {noise});
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteFramebuffer(tile.fb);
      gl.bindTexture(gl.TEXTURE_2D, tile.tex);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      return tile.tex;
    };
    this.cloud = bake(1536, 1536, `
      void main() {
        vec4 warp = fbm(uv * 6., 6.);
        vec4 a = fbm(uv * 12. + warp.xy * 2.1, 12.);
        vec4 b = fbm(uv * 32. + a.xy * 3.3, 32.);
        frag = vec4(a.xy, b.xy);
      }`);
    this.stars = bake(2048, 2048, `
      vec3 stars(float scale, float threshold) {
        vec2 p = uv * scale;
        vec4 seed = texture(noise,(floor(p)+.5)/256.);
        seed.x = fract(seed.x + texture(noise,(floor(p/32.)+.5)/256.).b);
        vec2 r = (fract(p)-.5 - (seed.yz-.5)*.7) * (2048. / scale);
        float l = length(r);
        float flux = pow(saturate((seed.x-threshold)/(1.-threshold)), 3.);
        float star = exp(-l*l*(3.2-1.7*flux)) + .022*exp(-l*.67);
        if (scale < 100.) {
          star += flux*(.17*exp(-l*.39) + .23*exp(-min(abs(r.x),abs(r.y))*2.8-l*.29));
        }
        return flux * star * mix(vec3(.52,.72,1.),vec3(1.,.81,.57),seed.w);
      }
      void main() {
        vec3 c = stars(640.,.66)*.38 + stars(256.,.81)*.9 + stars(64.,.94)*1.9;
        frag = vec4(c,1.);
      }`);

    const common = `
      uniform sampler2D cloud, stars;
      uniform vec2 resolution, center;
      uniform float t, yaw, roll, pitch, radius;
      uniform vec4 pulse;
      vec4 field(vec2 v) { return texture(cloud, v, -.52); }

      vec2 position() {
        vec2 p = (uv-center)*resolution/radius;
        vec2 d = p - pulse.xy;
        float r = length(d);
        p -= d / (.05+r)*.095*exp(-sq((r-pulse.z*3.)*5.))*pulse.w;
        return rotate(-roll)*p;
      }
      vec3 background(vec2 p, vec3 warm, vec3 cool) {
        vec2 v = p*.091 + vec2(yaw*.035+.41,pitch*.096+.24);
        vec4 a = field(v*.64);
        vec4 b = field(v*1.5+.08*a.xy);
        float lane = abs(p.y+.85*a.y+.28*b.z-.53+.14*p.x);
        float nebula = pow(max(0., a.x*.8+b.z*.63-.39),2.4) + .005;
        vec3 dust = mix(cool, warm, smoothstep(.28,.68,b.y+.09*p.y));
        vec3 fog = dust*nebula*(.37+2.8*exp(-lane*1.7))*(.5+b.x);
        fog += dust*pow(max(0., b.x+.48*a.y+.44*b.w-.75),2.7)*.94;
        vec3 specks = texture(stars, v*1.32, -.75).rgb;
        return vec3(.012,.013,.022) + fog + specks * (.97 + .22*sin(t*1.3+b.z*42.)) * (.26+.88*smoothstep(.22,.63,a.z));
      }
    `;
    this.hole = program(common + `
      uniform highp sampler2D lens;
      float distanceAt(float b, float angle) {
        vec2 u = texture(lens,vec2(b*.125, (.5+angle*73.)/512.)).rg;
        return 1./max(.001, dot(u,vec2(256.,1.)*(255./24000.)));
      }
      // Wrapped differential rotation. Blend two staggered flows to limit
      // texture stretching without ever rewinding the visible disk.
      vec4 flow(vec2 p, float velocity) {
        float clock = .075*t;
        float f = fract(clock);
        float g = fract(clock+.5);
        vec2 drift = vec2(velocity,.028);
        vec4 a = field(p-drift*(f-.5));
        vec4 b = field(p-drift*(g-.5)+.5);
        return mix(a,b,.5+.5*cos(TAU*f));
      }
      vec3 disk(float r, float side, float a, float order) {
        if (r > 7.96 || r < 1.02) return vec3(0.);
        float l = log(r);
        float omega = 1./(r*sqrt(r));
        float ring = r-1.105;
        vec2 p = vec2(a/TAU+.12*l, l);
        vec4 clumps = flow(p * vec2(1.,1.44), omega*1.29);
        float warp = (clumps.r-.5)*.204+(clumps.a-.5)*.044;
        vec4 bands = flow(vec2(p.x+.025*l, 3.8*(l+warp*.66)),omega*1.2);
        vec4 threads = field(vec2(2.*p.x-t*.075, 9.*(l+warp*.44)+bands.y*.32));
        float grain = 2.72*(clumps.x-.5)+2.22*(clumps.z-.5)+
                      2.8*(bands.w-.5)+2.2*(bands.x-.5)+1.54*(threads.z-.5);
        float intensity = exp2(grain*1.8);
        float edge = smoothstep(-.105,.23,ring+warp*.68);
        float fade = fall(3.4,7.98,r+warp*6.);
        float heat = edge*fade*exp(-max(0.,ring)*1.04);
        float doppler = 1.-side*.5/sqrt(r);
        heat *= intensity*doppler*doppler;
        heat *= mix(1.,.31,order);
        vec3 col = mix(vec3(1.,.21,.05),vec3(1.,.74,.45), saturate(1.02-.68*l-.45*side));
        return col*heat*2.44;
      }
      void main() {
        vec2 p = position();
        float b = max(length(p), .0001);
        vec2 dir = p/b;
        float s = sin(pitch), c = cos(pitch);
        float theta = atan(abs(s)+.0001,-dir.y*c);
        float angle = atan(-dir.y,dir.x*s) + yaw;
        float r = distanceAt(b,theta);
        float r2 = distanceAt(b,theta+PI);
        float side = sin(theta)*dir.x*c;
        float delta = max(.0001,b-1.);
        vec2 bent = p-dir*(.65/b+.13*log(1.+1./delta));
        vec3 col = background(bent,vec3(.42,.22,.14),vec3(.18,.28,.48))*smoothstep(1.,1.04,b);
        vec3 primary = disk(r,side,angle,0.);
        vec3 secondary = disk(r2,-side,angle+PI,1.);
        col *= 1.-smoothstep(.08,.67,primary.r+secondary.r);
        col += primary + secondary;
        float dx = abs(b-1.);
        float width = max(.003, .8/radius);
        vec3 hot = vec3(1.,.64,.32);
        col += hot*(1.47*exp(-dx/width)+.35*exp(-dx*74.)+.05*exp(-dx*12.))*fall(.1,.75,primary.r);
        frag = vec4(col*.25,1.);
      }`);
    this.galaxy = program(common + `
      // Logarithmic density waves. Mix cloud layers of different angular
      // velocities so that dust moves through the spiral arms.
      void main() {
        vec2 p = position();
        vec2 disk = p / vec2(1.,sin(pitch));
        float r = length(disk)+.001;
        float tick = t;
        vec2 q = rotate(yaw - tick*.042 - 3.7*log(1.+r))*disk;
        vec4 f = field(q*.18+.31);
        vec4 w = field(rotate(-tick*.022)*q*.37+.23*f.zw);
        float angle = atan(q.y,q.x) + (f.b-.5)*.5;
        float lane = .5+.5*cos(angle*2.+.24*sin(4.*angle+f.g*3.));
        float arm = exp(-sq((1.-lane)*3.));
        float falloff = exp(-.39*r*r);
        float clouds = pow(max(.0,.8*f.r+.9*w.b+.7*w.r-.75),2.3);
        vec3 col = background(p,vec3(.29,.15,.46),vec3(.05,.21,.48));
        vec3 arms = mix(vec3(.32,.32,1.),vec3(.18,.7,1.),f.g);
        arms = mix(arms, vec3(1.,.29,.48),smoothstep(.47,.8,w.a));
        col += arms*clouds*(.21+2.2*arm)*falloff*2.8;
        float streak = pow(max(.001,f.a+.7*w.g-.31),2.);
        col += vec3(.22,.46,1.)*streak*(.08+.59*lane)*falloff;
        col += vec3(1.,.73,.53)*(1.7*exp(-2.9*r)+3.4*exp(-7.*r));
        col *= 1.-smoothstep(.39,.82,f.z*.8+w.z*.45)*smoothstep(.05,.9,r)*(.43+.51*(1.-arm));
        float d = length(p);
        col += vec3(1.,.85,.72)*(.65*exp(-4.*d)+.055/(.001+d*d));
        frag = vec4(col*.25,1.);
      }`);

    this.pulsar = program(common + `
      void main() {
        vec2 p = position();
        float clock = t;
        float r = length(p);
        vec3 col = background(p,vec3(.34,.07,.29),vec3(.17,.1,.62));
        vec4 clouds = field(rotate(.06*clock+yaw)*p*.17+.24);
        vec4 dust = field(rotate(-.04*clock)*p*.45+.18*clouds.xy);
        float a = atan(p.y,p.x+.000001);
        // Polar jets with a slowly precessing axis, and shock fronts.
        float tilt = .12*sin(.64*clock+yaw);
        vec2 beam = rotate(tilt)*p;
        float h = abs(beam.y);
        float width = .017+.065*h;
        float wobble = sin(5.5*h-3.*clock)*h*.016;
        float d = abs(beam.x+sign(beam.y)*wobble);
        float path = d/width;
        float pulseWave = pow(.5+.5*cos(11.*h-4.*clock),3.);
        vec3 jetColor = mix(vec3(1.,.16,.55),vec3(.27,.44,1.),smoothstep(-.5,.5,beam.y));
        col += jetColor*exp(-path*.6)*exp(-h*.57)*(.5+1.8*pulseWave+3.*dust.r);
        col += vec3(.79,.88,1.)*exp(-path*2.9-h*.45)*4.;
        float plasma = (clouds.x+dust.r*.87+clouds.w*.52-.78);
        float v = (r-.23)*4.6-1.85*clock;
        float shock = pow(saturate(.5+.5*cos(v+plasma*2.)),4.);
        col += mix(vec3(.22,.11,1.),vec3(1.,.07,.47),dust.y)*
               (.26+shock*1.25)*sq(max(plasma,0.))*exp(-.86*r);
        float rays = field(vec2(a/TAU+clock*.03,r*.04-clock*.023)).z;
        col += vec3(.39,.22,.97)*(.22+1.9*sq(rays))*exp(-2.3*r);
        float core = r-.185;
        col += vec3(.53,.71,1.)*(.85*exp(-core*8.)+2.*exp(-abs(core)*22.));
        col += vec3(.88,.86,1.)*smoothstep(-.05,.16,-core)*4.;
        frag = vec4(col*.25,1.);
      }`);

    // Analytic orbits let every star advance independently on the GPU.
    this.points = program(`
      in vec3 light;
      in float sharp;
      void main() {
        vec2 p = gl_PointCoord*2.-1.;
        float d = length(p);
        float spark = exp(-d*d*4.)*fall(.78,1.,d);
        if (sharp > .0) {
          spark = exp(-d*d*158.)+.084*exp(-d*4.)+.22*exp(-min(abs(p.x),abs(p.y))*64.-d*3.);
        }
        frag = vec4(light*spark*.25,1.);
      }`, `#version 300 es
      precision highp float;
      uniform float radius, pitch, yaw, roll, t, model, scale;
      uniform vec2 center, resolution;
      uniform vec4 pulse;
      out vec3 light;
      out float sharp;
      out vec2 uv;
      vec4 hash(uint n) {
        uvec4 v = n*uvec4(243871u,35413u,91817u,87127u);
        v = (v ^ (v>>16u))*0x7feb352du;
        v = (v ^ (v>>15u))*0x846ca68bu;
        return vec4(v ^ (v>>16u)) / 4294967296.;
      }
      mat2 rotate(float a) {
        return mat2(cos(a),sin(a),-sin(a),cos(a));
      }
      void main() {
        int i = gl_VertexID;
        vec4 h = hash(uint(i+17)), k = hash(uint(i+499991));
        float tick = t;
        vec2 p;
        float size;
        float power = pow(k.z, 6.);
        sharp = 0.;
        if (i < 1150) {
          p = (h.xy-.5)*vec2(13.,9.)-vec2(yaw*.32,pitch*.91);
          p = mod(p+vec2(6.5,4.5),vec2(13.,9.))-vec2(6.5,4.5);
          light = mix(vec3(.48,.66,1.),vec3(1.,.81,.59),h.z)*(.9+3.6*power);
          light *= .83+.17*sin(t*1.7+h.w*53.);
          if (model < .5) light *= smoothstep(1.25,1.9,length(p));
          size = 10.+power*21.;
          sharp = 1.;
        } else if (model < .5) {
          float r = 1.29+5.4*h.x*h.x;
          float a = 6.283*h.y+.66*tick/(r*sqrt(r))-yaw;
          float height = (k.x+k.y-1.)*(.15+.28*r)*(.36+h.w*h.w);
          float z = sin(a)*r;
          p = vec2(r*cos(a), height*cos(pitch)-z*sin(pitch));
          float intensity = (.22+power*2.6)*smoothstep(1.04,1.8,length(p));
          light = mix(vec3(1.,.35,.08),vec3(1.,.91,.68),h.z)*intensity*(.6+.4*sin(12.*k.y+t*2.));
          size = 1.25+3.32*power;
          if (k.w>.94) { sharp = 1.; size *= 4.; light *= 2.; }
        } else if (model < 1.5) {
          float r = .01+3.5*pow(h.x,1.18);
          float a = 3.7*log(1.+r)+3.14159*floor(h.y*2.)-yaw+.042*tick;
          float width = (.13+.56*h.z*h.z);
          a += width*(k.x+k.y+h.w-1.5)*2.4;
          // Epicyclic drift through the spiral density wave.
          a += .11*sin(tick*.8/(.35+r)+h.w*6.28);
          if (h.y<.22) a = h.z*6.283-yaw+tick*.22/(.35+r);
          p = vec2(cos(a),sin(a)*sin(pitch))*r;
          p.y += (k.w+h.z-1.)*(h.y<.22?.64:.18)*cos(pitch);
          size = 1.18+1.69*power;
          if (h.w>.981) { size *= 5.; sharp = 1.; }
          light = mix(vec3(.26,.49,1.),vec3(1.,.76,.49),.48*k.w+.45*exp(-r));
          light *= (.32+1.5*power)*exp(-.24*r*r);
        } else {
          // A dipole field line follows r = L sin²(theta).
          float shell = floor(h.x*36.)/36.;
          float L = .56+2.6*shell*shell+.028*k.y;
          float a = fract(k.x+tick*.11/(L+.5))*3.14159;
          float r = L*sin(a)*sin(a);
          float phi = 3.14159*floor(h.y*2.)+.68*sin(shell*14.+tick*.6)-yaw+.04*k.w;
          float x = r*sin(a);
          p = vec2(x*cos(phi),r*cos(a)*cos(pitch)+x*sin(phi)*sin(pitch));
          p = rotate(-.12*sin(.64*tick+yaw))*p;
          light = mix(vec3(.21,.48,1.),vec3(1.,.085,.58),shell);
          light *= (.24+power*1.3)*smoothstep(.19,.62,r)*(1.4-.98*shell)*(.63+.37*cos(8.*a-2.*tick));
          size = 1.8+power*2.48;
        }
        p = rotate(roll)*p;
        vec2 d = p-pulse.xy;
        float dist = length(d);
        float wave = (dist-3.*pulse.z)*5.;
        p += d/(dist+.05)*.095*exp(-wave*wave)*pulse.w;
        gl_Position = vec4(2.*(center + p*radius/resolution)-1.,0.,1.);
        gl_PointSize = size*scale;
        uv = vec2(0.);
      }`);
    this.bursts = program(`
      in float energy;
      uniform vec3 tint;
      void main() {
        float tip = exp(-sq(uv.y*2.7)-sq((uv.x-.93)*10.));
        float streak = sq(uv.x)*exp(-sq(uv.y*3.7));
        frag = vec4(energy*(streak*tint*.31 + tip*mix(tint,vec3(1.),.54)*.45),1.);
      }`,`#version 300 es
      layout(location=0) in vec2 tail;
      layout(location=1) in vec3 head;
      uniform vec2 resolution, center;
      uniform float radius;
      out float energy;
      out vec2 uv;
      void main() {
        // Camera-facing strip, tapered in the fragment shader.
        uv = vec2(float(gl_VertexID/2),float(gl_VertexID%2)*2.-1.);
        vec2 direction = head.xy-tail;
        vec2 normal = vec2(-direction.y,direction.x)/max(.0001,length(direction));
        float width = clamp(radius*.017,1.85,5.)*(.6+.24*head.z);
        vec2 p = mix(tail,head.xy,uv.x)*radius+normal*width*uv.y;
        gl_Position = vec4((center+p/resolution)*2.-1.,0.,1.);
        energy = head.z;
      }`);
    this.particleBuffer = gl.createBuffer();

    this.shrink = program(`
      uniform sampler2D image;
      uniform vec2 pixel;
      void main() {
        vec2 d = pixel * .83;
        frag = texture(image, uv)*.25
            + .1875*(texture(image,uv+d)+texture(image,uv-d)
            + texture(image,uv+vec2(-d.x,d.y))+texture(image,uv+vec2(d.x,-d.y)));
      }`);
    this.finish = program(`
      uniform sampler2D scene, blur1, blur2, blur3, blur4, blur5, blur6;
      uniform float glow, transition;
      uniform sampler2D previous;
      uniform vec3 tint;
      vec3 blur(sampler2D tex) {
        vec2 d = .6/vec2(textureSize(tex,0));
        return .25*(texture(tex,uv+d).rgb+texture(tex,uv-d).rgb+
                texture(tex,uv+vec2(-d.x,d.y)).rgb+texture(tex,uv+vec2(d.x,-d.y)).rgb);
      }
      void main() {
        vec3 light = texture(scene,uv).rgb*4.;
        vec3 bloom = .11*blur(blur1)+.105*blur(blur2)+.135*blur(blur3)+
                     .19*blur(blur4)+.19*blur(blur5)+.165*blur(blur6);
        light += bloom*glow*4.*tint;
        light *= 1.-.84*dot(uv-.5,uv-.5);
        vec3 c = 1.-exp(-light);
        float grain = fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
        if (transition < 1.) {
          vec2 d = uv-.5;
          float phase = smoothstep(0.,1.,transition);
          vec3 last = texture(previous, .5+d/(1.+.75*phase)).rgb;
          c = mix(last,c,smoothstep(0.,.68,phase-.43*length(d)));
        }
        frag = vec4(c+(grain-.5)*.019,1.);
      }`);
  }

  resize(w, h) {
    const gl = this.gl;
    if (this.screen?.w === w && this.screen?.h === h) return;
    for (const target of this.layers || []) {
      gl.deleteFramebuffer(target.fb);
      gl.deleteTexture(target.tex);
    }
    if (this.previous) {
      gl.deleteFramebuffer(this.previous.fb);
      gl.deleteTexture(this.previous.tex);
      this.previous = null;
    }
    this.last = null;
    this.screen = {w, h, fb:null};
    gl.canvas.width = w;
    gl.canvas.height = h;
    this.layers = Array.from({length: 7}, (_, i) => this.target(Math.max(1,w>>i), Math.max(1,h>>i)));
  }

  capture() {
    if (!this.last) return;
    this.previous ??= this.target(this.screen.w, this.screen.h);
    this.finish(this.previous, {...this.last.textures,previous:this.last.textures.scene}, this.last.values);
  }

  draw(scene, uniforms, glow, trails, transition = 1) {
    const layers = this.layers;
    const gl = this.gl;
    const render = [this.hole, this.galaxy, this.pulsar][scene];
    render(layers[0], {cloud:this.cloud, stars:this.stars, lens:this.lens}, uniforms);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    this.points(layers[0], {}, {...uniforms, model:scene, scale:Math.max(.83,Math.min(2,this.screen.h/900))},
      [6900, 147000, 103000][scene], gl.POINTS);
    if (trails?.length) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.particleBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, trails, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 20, 0);
      gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 20, 8);
      gl.vertexAttribDivisor(0, 1);
      gl.vertexAttribDivisor(1, 1);
      const tint = [[1,.51,.14],[.38,.69,1],[.87,.47,1]][scene];
      this.bursts(layers[0], {}, {...uniforms,tint}, 4, gl.TRIANGLE_STRIP, trails.length/5);
      gl.vertexAttribDivisor(0, 0);
      gl.vertexAttribDivisor(1, 0);
      gl.disableVertexAttribArray(0);
      gl.disableVertexAttribArray(1);
    }
    gl.disable(gl.BLEND);
    const textures = {scene: layers[0].tex};
    for (let i=1; i<layers.length; i++) {
      const {w, h, tex} = layers[i-1];
      this.shrink(layers[i], {image:tex}, {pixel:[1/w,1/h]});
      textures['blur'+i] = layers[i].tex;
    }
    const tint = [[1,.49,.24],[.48,.65,1],[.6,.36,.98]][scene];
    this.last = {textures, values:{glow, tint, transition:1}};
    this.finish(this.screen, {...textures,previous:this.previous?.tex ?? textures.scene},
      {glow, tint, transition:this.previous ? transition : 1});
  }
}
