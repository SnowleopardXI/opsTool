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
import type {
  ServiceHealthResult,
  ServiceHealthStatus,
  SiteConfig,
  VMConfig,
  VMHealthResult,
} from "./types";

export type HealthDisplayStatus = ServiceHealthStatus | "warning";
export type ServiceHealthDisplay = Omit<ServiceHealthResult, "status"> & { status: ServiceHealthStatus };
export type VMHealthDisplay = Omit<VMHealthResult, "status"> & { status: ServiceHealthStatus };

interface VmHealthSummary {
  status: HealthDisplayStatus;
  title: string;
}

function serviceHealthKey(site: string, vm: string, service: string) {
  return `${site}/${vm}/${service}`;
}

function serviceProblemLabel(
  serviceName: string,
  service: VMConfig["services"][string],
  health: ServiceHealthDisplay | undefined,
) {
  if (!service.health_check) return null;
  if (!health || health.status === "unknown") return `${serviceName} (unknown)`;
  if (health.status === "checking") return `${serviceName} (checking)`;
  if (health.status === "unhealthy") return serviceName;
  return null;
}

export function healthTitle(
  health: ServiceHealthDisplay | VMHealthDisplay | undefined,
  hasHealthCheck: boolean,
) {
  if (!hasHealthCheck) return "No health check configured";
  if (!health || health.status === "checking") return "Checking health";
  if (health.status === "healthy") {
    return `Healthy${health.duration_seconds !== undefined ? ` in ${health.duration_seconds}s` : ""}`;
  }
  if (health.status === "unhealthy") return health.error || health.output || "Health check failed";
  return "Health unknown";
}

export function summarizeVmHealth(
  site: SiteConfig["site"],
  vmName: string,
  vm: VMConfig,
  vmHealth: VMHealthDisplay | undefined,
  healthByService: Record<string, ServiceHealthDisplay>,
): VmHealthSummary {
  const baseStatus = vm.health_check ? vmHealth?.status ?? "unknown" : "unknown";
  const baseTitle = healthTitle(vmHealth, Boolean(vm.health_check));

  if (baseStatus !== "healthy") {
    return { status: baseStatus, title: baseTitle };
  }

  const problemServices = Object.entries(vm.services)
    .map(([serviceName, service]) =>
      serviceProblemLabel(
        serviceName,
        service,
        healthByService[serviceHealthKey(site, vmName, serviceName)],
      ),
    )
    .filter((label): label is string => Boolean(label));

  if (problemServices.length === 0) {
    return { status: "healthy", title: baseTitle };
  }

  return {
    status: "warning",
    title: `VM check passed, but the following service failed: ${problemServices.join(", ")}`,
  };
}
