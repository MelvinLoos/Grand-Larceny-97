import { BitmapText, Container, Graphics, RenderTexture, Sprite, TilingSprite } from 'pixi.js';
import { isOnScreen } from '../city.js';
import { WATER } from '../palette.js';
import { simClock } from '../sim/clock.js';
import { cars, mission, player, view } from '../state.js';
import { canvasTexture, drawRegion, makeCanvas } from './bake.js';
import { particleFrames } from './particlepool.js';
import { cctvView } from './views.js';

// Corner CCTV picture-in-picture: a small top-down camera on something the player cannot see. Sources, in priority:
//  1. an armed car bomb that is off screen (kept for 1.5 s after it goes off, to watch it)
//  2. the boss of an "assassinate" job while he is off screen and within 3000 px
// It renders the world layers (ground, decals, cars, peds, particles; no building extrusions) into a small
// nearest-neighbour RenderTexture at 15 Hz and shows it as a green-tinted, scanlined, pixel-chunky corner window.
const RT_W = 192;
const RT_H = 144;
const RATE = 1 / 15;
const HOLD = 1.5; // seconds a bomb camera stays after the blast
const BOSS_RANGE = 3000;

export class Cctv {
    constructor(parent, renderer, world) {
        this.renderer = renderer;
        this.world = world;
        this.rt = null; // created the first time a camera is needed
        this.root = parent.addChild(new Container());
        this.root.visible = false;
        this.active = false;
        this.last = -1;
        this.hold = null;
        this.scale = 0;
        this.label = '';
        this.shownLabel = '';
        this.second = -1;
        cctvView.zoom = 0.8;
        cctvView.w = RT_W;
        cctvView.h = RT_H;
    }
    init() {
        this.rt = RenderTexture.create({ width: RT_W, height: RT_H, resolution: 1, scaleMode: 'nearest' });
        this.screen = new Sprite(this.rt);
        this.screen.tint = 0x9ee8a8;
        const lines = makeCanvas(1, 2);
        drawRegion(lines, 0, 0, 1, (g) => {
            g.fillStyle = 'rgba(0, 0, 0, 0.32)';
            g.fillRect(0, 1, 1, 1);
        });
        this.scan = new TilingSprite({ texture: canvasTexture(lines), width: RT_W, height: RT_H });
        this.frame = new Graphics();
        this.rec = new Sprite(particleFrames().disc);
        this.rec.anchor.set(0.5);
        this.rec.tint = 0xff3b30;
        this.rec.width = this.rec.height = 7;
        this.rec.position.set(10, 11);
        this.text = new BitmapText({
            text: '',
            style: { fontFamily: 'Barlow Condensed', fontWeight: '700', fontSize: 13, fill: '#b8ffb0' }
        });
        this.text.position.set(19, 4);
        this.root.addChild(this.screen, this.scan, this.frame, this.rec, this.text);
    }
    // Picks what the camera looks at this frame and sets the CCTV view before the frame is built. Returns true if on.
    pick(nowSec) {
        let t = null;
        for (const c of cars) {
            if (c.bombArmed && !isOnScreen(c.x, c.y, -40)) {
                t = { x: c.x, y: c.y, label: 'CAR BOMB' };
                break;
            }
        }
        if (t) this.hold = { ...t, until: nowSec + HOLD };
        else {
            const boss = mission.active && mission.type === 'assassinate' ? mission.targetEntity : null;
            if (boss && boss.hp > 0 && !isOnScreen(boss.x, boss.y, -40)) {
                if (Math.hypot(boss.x - player.x, boss.y - player.y) < BOSS_RANGE)
                    t = { x: boss.x, y: boss.y, label: 'TARGET' };
            }
            if (!t && this.hold && nowSec < this.hold.until) t = this.hold; // the bomb just went off: keep watching
        }
        cctvView.on = !!t;
        if (t) {
            cctvView.x = t.x;
            cctvView.y = t.y;
            this.label = t.label;
        }
        return cctvView.on;
    }
    // Draws the camera into its texture (15 Hz) and places the window in the corner
    render(nowSec, mainTransform) {
        const on = cctvView.on;
        if (on !== this.active) {
            this.active = on;
            this.root.visible = on;
            this.last = -1;
        }
        if (!on) return;
        if (!this.rt) this.init();
        const s = view.w < 600 ? 1 : 1.5;
        if (s !== this.scale) {
            this.scale = s;
            this.root.scale.set(s);
            this.frame
                .clear()
                .rect(0, 0, RT_W, RT_H)
                .stroke({ width: 3, color: 0x14130f })
                .rect(0, 0, RT_W, RT_H)
                .stroke({ width: 1, color: 0x6fbf7a });
            this.frame.rect(0, 0, RT_W, 17).fill({ color: 0x000000, alpha: 0.45 });
        }
        // left side under the status box (the minimap is top right)
        this.root.position.set(12, Math.max(view.insetTop + 8, 114));
        this.rec.alpha = Math.floor(nowSec * 2) % 2 === 0 ? 1 : 0.25;
        const sec = Math.floor(simClock.now);
        if (sec !== this.second || this.shownLabel !== this.label) {
            this.second = sec;
            this.shownLabel = this.label;
            const mm = String(Math.floor(sec / 60) % 60).padStart(2, '0');
            const ss = String(sec % 60).padStart(2, '0');
            this.text.text = `CAM 01  ${this.label}  ${mm}:${ss}`;
        }
        if (this.last >= 0 && nowSec - this.last < RATE) return;
        this.last = nowSec;
        // point the (render group) world at the camera, draw it, put the main camera back
        const w = this.world;
        w.position.set(RT_W / 2, RT_H / 2);
        w.scale.set(cctvView.zoom);
        w.pivot.set(cctvView.x, cctvView.y);
        this.renderer.render({ container: w, target: this.rt, clear: true, clearColor: WATER });
        w.position.set(mainTransform.px, mainTransform.py);
        w.scale.set(mainTransform.scale);
        w.pivot.set(mainTransform.pvx, mainTransform.pvy);
    }
}
