// How sharp to draw while the camera moves. A frame at rest is always drawn at the full pixel ratio;
// in motion the ratio drops only on a device that cannot keep up, and comes back when it can.
// The scene draws a lower ratio into part of its canvas (see LibraryScene.setScale).

/** Frames slower than this on average are falling behind a 60 Hz screen. */
const SLOW_MS = 22;
/** Frames this fast leave room to try a sharper picture. */
const FAST_MS = 18.5;
const STEPS = [1, 0.85, 0.7, 0.6, 0.5];
/** Frames to skip after a change: the first ones were still drawn, or timed, at the old ratio. */
const WARM = 3;
/** Slow frames in a row before stepping down: one hitch (a shader compiling, a collection) is not a slow device. */
const SLOW_RUN = 4;
/** Moving frames at a good rate before trying one step sharper. Doubles each time the try fails. */
const PATIENCE = 90;

export class MotionResolution {
  private last: number;
  private average = 0;
  private frames = 0;
  private slow = 0;
  private patience = PATIENCE;
  private raised = false;

  /** `full` is the pixel ratio at rest. In motion it starts `step` steps lower and never drops below `floor`. */
  constructor(
    readonly full: number,
    private floor = Math.min(full, Math.max(0.75, full / 2)),
    private step = 0,
  ) {
    const reached = STEPS.findIndex((s) => full * s <= this.floor);
    this.last = reached < 0 ? STEPS.length - 1 : reached;
    this.step = Math.min(step, this.last);
  }

  /** The pixel ratio for frames in motion. */
  get ratio() {
    return Math.max(this.floor, this.full * STEPS[this.step]!);
  }

  /** The camera came to rest: the next motion is timed afresh, from the ratio the last one ended on. */
  rest() {
    this.frames = 0;
  }

  /** A frame in motion took `ms` since the one before. Returns the ratio for the next. */
  moved(ms: number) {
    if (++this.frames <= WARM) return this.ratio;
    ms = Math.min(ms, 2 * SLOW_MS); // a long stall says nothing about the frames around it
    this.average = this.frames === WARM + 1 ? ms : this.average * 0.8 + ms * 0.2;
    this.slow = this.average > SLOW_MS ? this.slow + 1 : 0;
    if (this.slow >= SLOW_RUN && this.step < this.last) {
      this.step++;
      this.slow = 0;
      // A try at a sharper picture that did not hold: wait longer before the next
      this.patience = this.raised ? Math.min(this.patience * 2, 16 * PATIENCE) : this.patience;
      this.raised = false;
      this.frames = 0;
    } else if (this.step > 0 && this.frames > this.patience && this.average < FAST_MS) {
      this.step--;
      this.raised = true;
      this.frames = 0;
    }
    return this.ratio;
  }
}
