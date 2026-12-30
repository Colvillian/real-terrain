// src/hud/playback.js — diurnal clock for the Time slider.
// Steps the 15-min slider through the day (+15 min per tick, wrapping
// 23:45 -> 00:00). The tick is self-rescheduling: the next step is armed
// only after the current onTick() render finishes, so slower devices never
// pile up timers or lock the UI thread. Pausing stops ONLY the clock — the
// wind particle loop lives in flow-canvas.js and keeps flowing.

const STEP_MS = 400;
const SLOTS_PER_DAY = 96;

export class Playback {
  constructor({ button, onTick }) {
    this.button = button;
    this.onTick = onTick;
    this.playing = false;
    this._timer = 0;
    button.addEventListener('click', () => this.toggle());
  }

  toggle() {
    if (this.playing) this.stop();
    else this.start();
  }

  start() {
    this.playing = true;
    this._sync();
    this._schedule();
  }

  _schedule() {
    this._timer = setTimeout(() => {
      this.onTick(); // render finishes before the next tick is armed
      this._schedule();
    }, STEP_MS);
  }

  stop() {
    this.playing = false;
    clearTimeout(this._timer);
    this._timer = 0;
    this._sync();
  }

  _sync() {
    this.button.textContent = this.playing ? '❚❚' : '▶';
    this.button.title = this.playing ? 'Pause playback' : 'Play through the day';
    this.button.classList.toggle('on', this.playing);
    this.button.setAttribute('aria-pressed', String(this.playing));
  }
}

export const nextSlot = (slot) => (slot + 1) % SLOTS_PER_DAY;