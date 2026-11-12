/*
 * code is far away from bugs with Hatsune Miku protecting
 * With Miku's leek and song, bugs fade into silence.
 *
 * Miku Guardian in VSCode
 *               39       39
 *              ┏┓       ┏┓
 *             ┏┛┻━━━━━━━┛┻┓
 *         ♪━━━┫   ◕   ◕   ┣━━━♪
 *             ┃     ▽     ┃
 *             ┃  ネギ ミク ┃
 *             ┗━┓       ┏━┛
 *               ┃       ┗━━━━━┓
 *               ┃  Sing Code  ┣━┓
 *               ┃  Kill BUGs  ┏━┛
 *               ┃  Build OK   ┃
 *               ┗┓┓┏━━━━━━━┳┓┏┛
 *                ┃┫┫       ┃┫┫
 *                ┗┻┛       ┗┻┛
 *
 *         ♪ Miku Miku ni shite ageru ♪
 */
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
