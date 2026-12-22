import { createClimateService } from './climateService.ts';
import type { ClimateReply, ClimateRequest } from './protocol.ts';

/** The parts of a worker's global scope used here; the DOM types lack them. */
interface WorkerScope {
  onmessage: ((event: MessageEvent<ClimateRequest>) => void) | null;
  postMessage(message: ClimateReply, transfer: Transferable[]): void;
}
const scope = self as unknown as WorkerScope;

// A message to ourselves queues behind any request that has already arrived.
const channel = new MessageChannel();
const paused: (() => void)[] = [];
channel.port1.onmessage = () => paused.shift()?.();
const pause = (): Promise<void> => new Promise((resolve) => {
  paused.push(resolve);
  channel.port2.postMessage(null);
});

/** Hands buffers over instead of copying them. */
function buffersOf(reply: ClimateReply): Transferable[] {
  if ('error' in reply) return [];
  const { wind, moisture, hydrology, ...rest } = reply.climate;
  const fields = [rest, wind, moisture, hydrology].flatMap((group) => Object.values(group) as unknown[]);
  return [...new Set(fields.filter((field) => ArrayBuffer.isView(field)).map((field) => field.buffer as ArrayBuffer))];
}

const handle = createClimateService((reply) => scope.postMessage(reply, buffersOf(reply)), pause);
scope.onmessage = (event) => handle(event.data);
