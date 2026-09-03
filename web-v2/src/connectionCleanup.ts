type ConnectionReleaser = () => Promise<void>;

const releasers = new Set<ConnectionReleaser>();

export function registerConnectionReleaser(releaser: ConnectionReleaser) {
  releasers.add(releaser);
  return () => releasers.delete(releaser);
}

export async function releaseActiveConnections() {
  const results = await Promise.allSettled([...releasers].map((release) => release()));
  for (const result of results) {
    if (result.status === "rejected") {
      console.warn("Failed to release a browser-owned connection.", result.reason);
    }
  }
}
