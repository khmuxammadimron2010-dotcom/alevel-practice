// The run behind "Read all photos", without any React: three photos at a time, and fewer as soon as there is trouble.
import type { ReadOutcome } from "./read/route";

const AT_ONCE = 3;
const WAITS = [10, 30, 60, 120, 300]; // seconds; after that the run stops

type Options = {
  ask: (id: number) => Promise<ReadOutcome>;
  stopped: () => boolean; // the person pressed Stop or left the page
  sleep: (seconds: number) => Promise<void>;
  onDone: (outcome: ReadOutcome) => void;
  onWait: (why: string) => void; // "" = going on
  onHalt: (why: string) => void;
};

export async function readAll(ids: number[], o: Options): Promise<void> {
  const todo = [...ids];
  let active = Math.min(AT_ONCE, todo.length);
  let halted = false;
  let waits = 0; // in a row
  const over = () => halted || o.stopped();

  async function worker() {
    while (!over() && todo.length > 0) {
      const id = todo.shift()!;
      const outcome = await o.ask(id);
      if (outcome.result === "stop") {
        halted = true;
        o.onHalt(outcome.message);
      } else if (outcome.result === "busy") {
        todo.unshift(id); // nothing is lost: this photo is asked for again
        // OpenRouter sometimes allows only a few photos at the same time: first go on with fewer, and only the last one waits.
        if (active > 1) break;
        if (waits >= WAITS.length) {
          halted = true;
          o.onHalt(`${outcome.message} Try again later: everything so far is saved.`);
        } else if (!over()) {
          o.onWait(`${outcome.message} Trying again in ${WAITS[waits]} seconds.`);
          await o.sleep(WAITS[waits++]);
          if (!over()) o.onWait("");
        }
      } else {
        waits = 0;
        o.onDone(outcome);
      }
    }
    active--;
  }
  await Promise.all(Array.from({ length: active }, worker));
}
