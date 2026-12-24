import { Queue } from './queue.js';

const queue = new Queue({ concurrency: 3, retries: 2, delay: (n) => 100 * n });

export const resizeAll = (files, resize) => Promise.all(files.map((f) => queue.add(() => resize(f))));
export const finished = () => queue.drain();
