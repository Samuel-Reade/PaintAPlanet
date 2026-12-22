import { graphics } from './render/support.ts';
import { showStill } from './ui/still.ts';

if (graphics === 'none') {
  showStill('This planet is drawn with WebGL 2, which this browser does not offer. '
    + 'Try an up-to-date browser, or turn on hardware acceleration in its settings.');
} else {
  import('./app/planet.ts').catch((error: unknown) => {
    console.error(error);
    showStill('The planet could not start. Reload the page to try again.');
  });
}
