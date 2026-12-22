/** Loudness of the wind at its strongest and of the rumble, 0 to 1. Both stay in the background. */
const WIND_GAIN = 0.24;
const RUMBLE_GAIN = 0.7;
/** Time for a sound to come in or die away by 63%, seconds. */
const FADE_IN = 0.06;
const FADE_OUT = 0.25;
/** The rumble lasts this long after the ground last moved, seconds. */
const RUMBLE_SECONDS = 0.15;

/** Optional sound, made on the spot: a light wind, and a rumble while the ground moves. */
export class Sound {
  private context: BaseAudioContext | undefined;
  private output: GainNode | undefined;
  private ground: GainNode | undefined;
  private wanted = false;
  private hidden = false;

  /** Browsers only allow sound after a click, so nothing exists before the first one. */
  set on(on: boolean) {
    this.wanted = on;
    if (on && !this.context) this.build(new AudioContext());
    this.output?.gain.setTargetAtTime(on ? 1 : 0, this.context!.currentTime, FADE_OUT);
    this.wake();
  }

  /** Silences everything while the page is hidden. */
  set asleep(asleep: boolean) {
    this.hidden = asleep;
    this.wake();
  }

  /** The ground is moving right now. */
  rumble(): void {
    if (!this.wanted || !this.context) return;
    const { gain } = this.ground!, now = this.context.currentTime;
    gain.cancelScheduledValues(now);
    gain.setTargetAtTime(RUMBLE_GAIN, now, FADE_IN);
    gain.setTargetAtTime(0, now + RUMBLE_SECONDS, FADE_OUT);
  }

  /** Connects the sounds to an audio context. Separate so that a test can record them. */
  build(context: BaseAudioContext): void {
    this.context = context;
    this.output = new GainNode(context, { gain: 0 });
    this.output.connect(context.destination);
    const noise = new AudioBufferSourceNode(context, { buffer: noiseBuffer(context), loop: true });

    const wind = new GainNode(context, { gain: WIND_GAIN / 2 });
    const whistle = new BiquadFilterNode(context, { type: 'bandpass', frequency: 420, Q: 0.8 });
    noise.connect(whistle).connect(wind).connect(this.output);
    // Two slow waves that never line up make the wind come and go.
    for (const [frequency, target, depth] of [[0.07, wind.gain, WIND_GAIN / 2], [0.11, whistle.frequency, 160]] as const) {
      const wave = new OscillatorNode(context, { frequency });
      wave.connect(new GainNode(context, { gain: depth })).connect(target);
      wave.start();
    }

    this.ground = new GainNode(context, { gain: 0 });
    // Laptop and phone speakers play little below 150 Hz, so the rumble sits just above.
    noise.connect(new BiquadFilterNode(context, { type: 'bandpass', frequency: 180, Q: 0.9 })).connect(this.ground).connect(this.output);
    noise.start();
  }

  /** Runs the sound only while someone can hear it, which saves battery. */
  private wake(): void {
    const { context } = this;
    if (!(context instanceof AudioContext)) return;
    if (this.wanted && !this.hidden) void context.resume();
    else if (this.hidden) void context.suspend();
    // Switched off: stop once the sound has died away, unless it is wanted again by then.
    else setTimeout(() => { if (!this.wanted) void context.suspend(); }, 6 * FADE_OUT * 1000);
  }
}

/** Four seconds of white noise, long enough that nobody hears it repeat. */
function noiseBuffer(context: BaseAudioContext): AudioBuffer {
  const buffer = context.createBuffer(1, 4 * context.sampleRate, context.sampleRate);
  const samples = buffer.getChannelData(0);
  for (let n = 0; n < samples.length; n++) samples[n] = 2 * Math.random() - 1;
  return buffer;
}
