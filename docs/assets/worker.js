/* Runs analyses off the main thread so the page stays responsive. */
importScripts("engine.js");

self.onmessage = (ev) => {
  const { id, type, jobs, opts } = ev.data;
  try {
    if (type === "analyze") {
      const results = [];
      jobs.forEach((job, j) => {
        const g = MotifEngine.buildGraph(job.nodes, job.edges);
        const r = MotifEngine.analyze(g, opts, (done, total) => {
          self.postMessage({ id, type: "progress", job: j, jobs: jobs.length, done, total, label: job.label });
        });
        r.label = job.label;
        r.key = job.key;
        results.push(r);
      });
      self.postMessage({ id, type: "done", results });
    }
  } catch (err) {
    self.postMessage({ id, type: "error", message: String(err && err.message || err) });
  }
};
