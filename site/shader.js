// MIT. Stationary cut glass; the light follows a pointer, never a clock.
import { mountShader } from './family-shader.js';

const lattice = `
precision highp float;
varying vec2 v_uv;
uniform vec2 u_resolution, u_pointer;
uniform vec3 u_bg, u_colorA, u_colorB;
uniform float u_pitch;
void main() {
  vec2 p = v_uv - vec2(.5, 1.0);
  vec2 q = p*u_resolution / (u_pitch*7.0);
  vec2 grid = vec2(q.x*.58+q.y, q.x*.58-q.y);
  vec2 t = fract(grid+.5)-.5;
  float edge = min(abs(t.x),abs(t.y));
  float beam = 1.0-smoothstep(.001,.018,edge);
  float pin = 1.0-smoothstep(.024,.042,length(t));
  float bevel = smoothstep(.02,.48,max(t.x,t.y));
  float plane = sin(dot(floor(grid+.5),vec2(13.2,4.1)))*.5+.5;
  float light = exp(-6.0*length(v_uv-u_pointer));
  float wing = smoothstep(.12,.53,abs(p.x)+p.y*.18);
  float band = pow(.5+.5*cos(9.0*abs(p.x)-7.2*p.y),3.0);
  float glass = .07 + band*.18 + plane*bevel*.1 + beam*.18 + pin*.46;
  vec3 dye = mix(u_colorA,u_colorB,smoothstep(.0,.65,-p.y+plane*.3));
  gl_FragColor = vec4(mix(u_bg,dye,glass*(wing+light*.32)+.05*v_uv.y),1.0);
}`;
const strata = `
precision highp float;
varying vec2 v_uv;
uniform vec2 u_resolution, u_pointer;
uniform vec3 u_bg, u_colorA, u_colorB;
uniform float u_pitch;
void main() {
  vec2 p = v_uv-.5;
  vec2 ratio = vec2(u_resolution.x/u_resolution.y,1.0);
  float spot = exp(-4.2*length((v_uv-u_pointer)*ratio));
  float dist = length(vec2(p.x*1.18,p.y+.58));
  float wave = 1.0-smoothstep(.0,.26,abs(dist-.52));
  float layer = (p.y - .52*abs(p.x) + wave*.12 + spot*.06)*u_resolution.y/(u_pitch*3.8);
  float rib = fract(layer);
  float edge = 1.0-smoothstep(.0,.045,rib);
  float slope = pow(rib,3.0)*.16+.045*cos(floor(layer)*2.0);
  float glow = (.13+edge*.29+slope)*(.46+wave*.6+spot*1.6);
  vec3 ink = mix(u_colorB,u_colorA,.5+.5*sin(layer*.3));
  gl_FragColor = vec4(mix(u_bg,ink,glow+spot*.14),1.0);
}`;

function palette() {
  const style = getComputedStyle(document.documentElement);
  const color = key => style.getPropertyValue(key).trim();
  return { bg: color('--bg'), colorA: color('--accent'), colorB: color('--ice') };
}
function mount(selector, fragment, defer) {
  const host = document.querySelector(selector);
  return mountShader({ host, fragment, defer, pointerTarget: host.parentElement, ...palette() });
}
const hero = mount('.hero-shader', lattice, false);
const footer = mount('.footer-shader', strata, true);
export const visualReady = hero.ready;
export function retint() {
  for (const shader of [hero, footer]) shader.setPalette(palette());
}
