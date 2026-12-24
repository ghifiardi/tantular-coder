// The data lives on a server now: every method returns a promise. get rejects when there is no such key.
const data = new Map();
const later = (work) => new Promise((resolve, reject) => {
  setTimeout(() => {
    try {
      resolve(work());
    } catch (e) {
      reject(e);
    }
  }, 1);
});

export const store = {
  get: (key) => later(() => {
    if (!data.has(key)) throw new Error(`no ${key}`);
    return structuredClone(data.get(key));
  }),
  put: (key, value) => later(() => void data.set(key, structuredClone(value))),
  keys: (prefix) => later(() => [...data.keys()].filter((k) => k.startsWith(prefix)).sort()),
};
