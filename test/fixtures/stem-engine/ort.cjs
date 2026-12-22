// Stands in for onnxruntime: each stem is a quarter of the sound. The "dml" engine dies at its third step.
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let runs = 0;
module.exports = {
  Tensor: class { constructor(type, data, dims) { Object.assign(this, { type, data, dims }); } },
  InferenceSession: {
    create: async (_path, { executionProviders: [ep] }) => ({
      async run({ mix }) {
        if (ep === 'dml' && ++runs === 3) process.exit(9);
        const data = new Float32Array(4 * mix.data.length);
        for (let s = 0; s < 4; s++) for (let i = 0; i < mix.data.length; i++) data[s * mix.data.length + i] = mix.data[i] / 4;
        await wait(Number(process.env.STEP_MS ?? 30));
        return { stems: { data } };
      },
      release: async () => {},
    }),
  },
};
