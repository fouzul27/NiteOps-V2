import os from 'node:os';
import { Worker } from 'node:worker_threads';
import bcrypt from 'bcryptjs';

// Hashing a password costs about 190 ms of CPU. Doing that on the event loop
// stalls every other request, so it runs in a small pool of worker threads.
// PASSWORD_WORKERS=0 runs it inline (single-threaded, for tests and tooling).
const configured = process.env.PASSWORD_WORKERS;
const poolSize = configured === undefined || configured === ''
    ? Math.max(1, Math.min(4, os.availableParallelism() - 1))
    : Number(configured);

if (!Number.isInteger(poolSize) || poolSize < 0 || poolSize > 16) {
    throw new Error('Invalid PASSWORD_WORKERS configuration');
}

export const PASSWORD_POOL_SIZE = poolSize;

const workerUrl = new URL('./password-worker.js', import.meta.url);
const idle = [];
const queue = [];
let started = 0;
let nextId = 1;

function spawn() {
    const worker = new Worker(workerUrl);
    const state = { worker, job: null };

    // Only keep the process alive while a job is running.
    worker.unref();

    worker.on('message', ({ id, result, error }) => {
        const job = state.job;
        if (!job || job.id !== id) return;

        state.job = null;
        worker.unref();

        if (error) job.reject(new Error(error));
        else job.resolve(result);

        release(state);
    });

    worker.on('error', error => {
        const job = state.job;
        state.job = null;
        started--;

        if (job) job.reject(error);
        pump();
    });

    started++;
    return state;
}

function release(state) {
    idle.push(state);
    pump();
}

function pump() {
    while (queue.length > 0) {
        let state = idle.pop();

        if (!state) {
            if (started >= poolSize) return;
            state = spawn();
        }

        const job = queue.shift();
        state.job = job;
        state.worker.ref();
        state.worker.postMessage(job.message);
    }
}

function run(message) {
    if (poolSize === 0) {
        return Promise.resolve(
            message.op === 'hash'
                ? bcrypt.hashSync(message.password, message.rounds)
                : bcrypt.compareSync(message.password, message.hash)
        );
    }

    return new Promise((resolve, reject) => {
        const id = nextId++;
        queue.push({ id, message: { ...message, id }, resolve, reject });
        pump();
    });
}

export const bcryptHash = (password, rounds) =>
    run({ op: 'hash', password, rounds });

export const bcryptCompare = (password, hash) =>
    run({ op: 'compare', password, hash });
