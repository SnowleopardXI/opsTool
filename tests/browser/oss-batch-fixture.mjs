export function createBatchFixture(state) {
  state.bulkInputs = [];
  state.bulkJob = null;
  state.holdJobs = false;
  let polls = 0;
  return function batchResponse(pathname, method, input) {
    if (/\/batch\/(query|download|delete)$/.test(pathname) && method === "POST") {
      state.bulkInputs.push(input);
      polls = 0;
      state.bulkJob = {
        id: "fixture-batch", action: input.action, bucket: input.bucket, prefix: input.prefix,
        state: "running", current: 0, total: input.keys.length, message: "Processing fixture objects",
        success: 0, failed: 0, objects: 0, bytes: 0, results: [], error: "", download: false,
      };
      return state.bulkJob;
    }
    if (/\/jobs$/.test(pathname) && method === "GET") return { job: state.bulkJob };
    if (/\/jobs\/fixture-batch\/stop$/.test(pathname)) {
      state.bulkJob.state = "cancelled";
      state.bulkJob.message = "Stopped fixture task";
      return state.bulkJob;
    }
    if (/\/jobs\/fixture-batch$/.test(pathname)) {
      const job = state.bulkJob;
      if (job.state === "running" && !state.holdJobs && ++polls >= 2) {
        const request = state.bulkInputs.at(-1);
        for (const raw of request.keys) {
          const key = request.selection || raw.startsWith("/") ? raw.replace(/^\//, "") : request.prefix + raw;
          const folderPrefix = key.endsWith("/") ? key : key + "/";
          const folder = key.endsWith("/") || (!request.selection && Object.keys(state.objects).some((value) => value.startsWith(folderPrefix)));
          let keys = folder ? Object.keys(state.objects).filter((value) => value.startsWith(folderPrefix)) : [key].filter((value) => Object.hasOwn(state.objects, value));
          if (request.action === "query") {
            const exists = keys.length > 0;
            job.success += Number(exists);
            job.failed += Number(!exists);
            job.objects += Number(exists);
            job.results.push({
              input: raw, key: folder ? folderPrefix : key, exists, kind: folder ? "folder" : exists ? "file" : null,
              status: exists ? "success" : "failed", message: exists ? "" : "Object storage request failed (NoSuchKey).",
              objects: Number(exists), bytes: 0,
            });
            continue;
          }
          if (folder && request.latest_json && !request.selection) keys = keys.filter((value) => value.toLowerCase().endsWith(".json")).sort().slice(-1);
          const size = keys.reduce((total, value) => total + new TextEncoder().encode(state.objects[value]).length, 0);
          if (keys.length) {
            job.success++;
            job.objects += keys.length;
            job.bytes += size;
            if (request.action === "delete") for (const value of keys) delete state.objects[value];
          } else job.failed++;
          job.results.push({
            input: raw, key: keys.length === 1 ? keys[0] : key, status: keys.length ? "success" : "failed",
            message: keys.length ? "" : "Object storage request failed (NoSuchKey).", objects: keys.length, bytes: size,
          });
        }
        job.current = job.total;
        job.state = "completed";
        job.message = "Fixture operation completed";
        job.download = request.action === "download" && job.success > 0;
      }
      return job;
    }
    return undefined;
  };
}
