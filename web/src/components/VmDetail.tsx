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
import { useEffect, useState } from "react";

import type { HealthCheckConfig, Selection, ServiceHealthResult, ServiceHealthStatus, SiteConfig, VMHealthResult } from "../types";
import { healthTitle, summarizeVmHealth } from "../health";
import { showAlert, showPrompt } from "./Dialog";
import { Pill } from "./Pill";
import { ShellScriptEditor } from "./ShellScriptEditor";

type EditableVmField = "ip" | "user" | "port" | "password" | "key";
type ServiceHealthDisplay = Omit<ServiceHealthResult, "status"> & { status: ServiceHealthStatus };
type VMHealthDisplay = Omit<VMHealthResult, "status"> & { status: ServiceHealthStatus };

interface Props {
	config?: SiteConfig;
	selection: Selection;
	devMode: boolean;
	healthByVm: Record<string, VMHealthDisplay>;
	healthByService: Record<string, ServiceHealthDisplay>;
	healthChecking: boolean;
	onChange: (config: SiteConfig) => void;
	onRefreshHealth: () => void;
	onOpenService: (selection: Required<Pick<Selection, "site" | "vm" | "service">>) => void;
	onRenameVm: (oldName: string, newName: string) => void;
	onDeleteVm: (vmName: string) => void;
	onRenameService: (vmName: string, oldName: string, newName: string) => void;
	onDeleteService: (vmName: string, serviceName: string) => void;
	theme?: "light" | "dark";
}

export function VmDetail({
	config,
	selection,
	devMode,
	healthByVm,
	healthByService,
	healthChecking,
	onChange,
	onRefreshHealth,
	onOpenService,
	onRenameVm,
	onDeleteVm,
	onRenameService,
	onDeleteService,
	theme = "light",
}: Props) {
	const [healthCheckExpanded, setHealthCheckExpanded] = useState(false);
	const [keyUploading, setKeyUploading] = useState(false);
	const selectedVm = selection.vm ? config?.vms[selection.vm] : undefined;
	const vmKey = `${config?.site ?? ""}/${selection.vm ?? ""}`;

	useEffect(() => {
		setHealthCheckExpanded(false);
	}, [vmKey]);

	if (!config || !selection.vm || !selectedVm) {
		return (
			<section className="panel detail-panel">
				<div className="panel-title">VM</div>
				<p className="muted">Select a VM from Home.</p>
			</section>
		);
	}

	const currentConfig = config;
	const currentVmName = selection.vm;
	const currentVm = selectedVm;
	const currentVmHealth = healthByVm[vmHealthKey(currentConfig.site, currentVmName)];
	const currentVmHealthSummary = summarizeVmHealth(
		currentConfig.site,
		currentVmName,
		currentVm,
		currentVmHealth,
		healthByService,
	);

	function vmHealthKey(site: string, vm: string) {
		return `${site}/${vm}`;
	}

	function serviceHealthKey(site: string, vm: string, service: string) {
		return `${site}/${vm}/${service}`;
	}

	function updateVm(field: EditableVmField, value: string | number) {
		onChange({
			...currentConfig,
			vms: {
				...currentConfig.vms,
				[currentVmName]: { ...currentVm, [field]: value },
			},
		});
	}

	function updateHealthCheck(healthCheck: HealthCheckConfig | null) {
		onChange({
			...currentConfig,
			vms: {
				...currentConfig.vms,
				[currentVmName]: { ...currentVm, health_check: healthCheck },
			},
		});
	}

	function enableHealthCheck() {
		updateHealthCheck(currentVm.health_check ?? { script: "true", variables: {}, timeout_seconds: 10 });
		setHealthCheckExpanded(true);
	}

	function disableHealthCheck() {
		updateHealthCheck(null);
		setHealthCheckExpanded(false);
	}

	function updateHealthCheckScript(value: string) {
		const currentHealthCheck = currentVm.health_check ?? { script: "", variables: {}, timeout_seconds: 10 };
		updateHealthCheck({ ...currentHealthCheck, script: value });
	}

	function updateHealthCheckTimeout(value: number) {
		const currentHealthCheck = currentVm.health_check ?? { script: "", variables: {}, timeout_seconds: 10 };
		updateHealthCheck({ ...currentHealthCheck, timeout_seconds: Math.max(1, Math.min(300, value || 1)) });
	}

	function updateHealthCheckVariables(variables: Record<string, string>) {
		const currentHealthCheck = currentVm.health_check ?? { script: "", variables: {}, timeout_seconds: 10 };
		updateHealthCheck({ ...currentHealthCheck, variables });
	}

	async function addHealthCheckVariable() {
		const name = await showPrompt("Variable name");
		if (!name) return;
		const variables = currentVm.health_check?.variables ?? {};
		if (variables[name] !== undefined) {
			void showAlert(`Variable "${name}" already exists.`);
			return;
		}
		updateHealthCheckVariables({ ...variables, [name]: "" });
	}

	async function renameHealthCheckVariable(oldName: string) {
		const newName = await showPrompt("New variable name", oldName);
		if (!newName || newName === oldName) return;
		const variables = currentVm.health_check?.variables ?? {};
		if (variables[newName] !== undefined) {
			void showAlert(`Variable "${newName}" already exists.`);
			return;
		}
		const { [oldName]: value, ...remaining } = variables;
		updateHealthCheckVariables({ ...remaining, [newName]: value });
	}

	function updateHealthCheckVariableDefault(name: string, value: string) {
		updateHealthCheckVariables({ ...(currentVm.health_check?.variables ?? {}), [name]: value });
	}

	function deleteHealthCheckVariable(name: string) {
		const { [name]: _deleted, ...remaining } = currentVm.health_check?.variables ?? {};
		updateHealthCheckVariables(remaining);
	}

	async function uploadVmKey(file: File | undefined) {
		if (!file) return;
		setKeyUploading(true);
		try {
			const buffer = await file.arrayBuffer();
			const bytes = new Uint8Array(buffer);
			let binary = "";
			const chunkSize = 0x8000;
			for (let index = 0; index < bytes.length; index += chunkSize) {
				binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
			}
			updateVm("key", btoa(binary));
		} finally {
			setKeyUploading(false);
		}
	}

	async function addService() {
		const name = await showPrompt("Service name");
		if (!name) return;
		if (currentVm.services[name]) {
			void showAlert(`Service "${name}" already exists.`);
			return;
		}
		onChange({
			...currentConfig,
			vms: {
				...currentConfig.vms,
				[currentVmName]: {
					...currentVm,
					services: {
						...currentVm.services,
						[name]: { location: ".", use_sudo: false, actions: {} },
					},
				},
			},
		});
		onOpenService({ site: currentConfig.site, vm: currentVmName, service: name });
	}

	function deleteService(serviceName: string) {
		onDeleteService(currentVmName, serviceName);
	}

	async function renameVm() {
		const name = await showPrompt("New VM name", currentVmName);
		if (!name || name === currentVmName) return;
		onRenameVm(currentVmName, name);
	}

	async function renameService(serviceName: string) {
		const name = await showPrompt("New service name", serviceName);
		if (!name || name === serviceName) return;
		onRenameService(currentVmName, serviceName, name);
	}

	return (
		<section className="panel detail-panel">
			<div className="panel-title">
				<span className="title-health-label">
					<span
						className={`service-health-dot inline ${currentVmHealthSummary.status}`}
						title={currentVmHealthSummary.title}
						aria-label={currentVmHealthSummary.title}
					/>
					VM: {currentVmName}
				</span>
				{devMode ? (
					<div className="title-actions">
						<span className="service-context">{currentConfig.site}</span>
						<button type="button" className="small-button" onClick={onRefreshHealth} disabled={healthChecking}>
							{healthChecking ? "Checking..." : "Health Check"}
						</button>
						<button type="button" className="small-button" onClick={renameVm}>
							Rename
						</button>
						<button type="button" className="small-button danger" onClick={() => onDeleteVm(currentVmName)}>
							Delete
						</button>
					</div>
				) : (
					<div className="title-actions">
						<span className="service-context">{currentConfig.site}</span>
						<button type="button" className="small-button" onClick={onRefreshHealth} disabled={healthChecking}>
							{healthChecking ? "Checking..." : "Health Check"}
						</button>
					</div>
				)}
			</div>

			{devMode ? (
				<>
					<div className="form-grid">
						<label>
							Site
							<input value={currentConfig.site} readOnly />
						</label>
						<label>
							VM IP
							<input value={currentVm.ip} onChange={(event) => updateVm("ip", event.target.value)} />
						</label>
						<label>
							SSH Port
							<input type="number" value={currentVm.port} onChange={(event) => updateVm("port", Number(event.target.value))} />
						</label>
						<label>
							SSH User
							<input value={currentVm.user} onChange={(event) => updateVm("user", event.target.value)} />
						</label>
						<label>
							Password
							<input type="password" value={currentVm.password ?? ""} onChange={(event) => updateVm("password", event.target.value)} />
						</label>
						<label className="full-width">
							SSH Key
							<div className="key-upload-row">
								<Pill announce loading={keyUploading} tone={keyUploading ? "info" : currentVm.key ? "success" : "neutral"}>
									{keyUploading ? "Reading key…" : currentVm.key ? "Configured" : "Not Configured"}
								</Pill>
								<input
									disabled={keyUploading}
									type="file"
									onChange={(event) => {
										void uploadVmKey(event.target.files?.[0]);
										event.target.value = "";
									}}
								/>
								<button type="button" onClick={() => updateVm("key", "")} disabled={!currentVm.key || keyUploading}>
									Clear Key
								</button>
							</div>
						</label>
					</div>

					<div className={healthCheckExpanded ? "health-check-editor action-content active" : "health-check-editor action-content"}>
						<div className="action-content-heading">
							<button
								type="button"
								className="action-summary-button"
								onClick={() => setHealthCheckExpanded((expanded) => !expanded)}
							>
								<span className="action-disclosure">{healthCheckExpanded ? "▾" : "▸"}</span>
								<span className="action-title">Health Check</span>
								<small>{currentVm.health_check ? "Enabled" : "Not configured"}</small>
							</button>
							<label className="checkbox-label">
								<input
									type="checkbox"
									checked={Boolean(currentVm.health_check)}
									onChange={(event) => (event.target.checked ? enableHealthCheck() : disableHealthCheck())}
								/>
								Enabled
							</label>
						</div>
						{healthCheckExpanded ? (
							currentVm.health_check ? (
								<div className="health-check-body action-content-body">
									<label>
										Check Script
										<ShellScriptEditor
											value={currentVm.health_check.script}
											onChange={updateHealthCheckScript}
											placeholder="echo true"
											minHeight="150px"
											theme={theme}
										/>
									</label>
									<label>
										Timeout Seconds
										<input
											type="number"
											min={1}
											max={300}
											value={currentVm.health_check.timeout_seconds}
											onChange={(event) => updateHealthCheckTimeout(Number(event.target.value))}
										/>
									</label>
									<div className="variable-editor action-variable-editor">
										<div className="subsection-title">
											Health Variables
											<button type="button" className="small-button" onClick={addHealthCheckVariable}>
												+ Variable
											</button>
										</div>
										<p className="muted">Use variables in scripts with placeholders like {"{{port}}"}.</p>
										<div className="variable-list">
											{Object.entries(currentVm.health_check.variables).length > 0 ? (
												Object.entries(currentVm.health_check.variables).map(([name, value]) => (
													<div className="variable-row" key={name}>
														<button type="button" className="variable-name" onClick={() => renameHealthCheckVariable(name)}>
															{name}
														</button>
														<input
															value={value}
															onChange={(event) => updateHealthCheckVariableDefault(name, event.target.value)}
															placeholder="Default value"
														/>
														<button type="button" className="small-button danger" onClick={() => deleteHealthCheckVariable(name)}>
															Delete
														</button>
													</div>
												))
											) : (
												<p className="muted">No variables defined.</p>
											)}
										</div>
									</div>
								</div>
							) : (
								<div className="health-check-body action-content-body">
									<p className="muted">No health check configured.</p>
								</div>
							)
						) : null}
					</div>
				</>
			) : null}

			<div className="subsection-title tab-section-title">
				Services
				{devMode ? (
					<button type="button" className="small-button" onClick={addService}>
						+ Service
					</button>
				) : null}
			</div>
			<div className="summary-list">
				{Object.entries(currentVm.services).length > 0 ? (
					Object.entries(currentVm.services).map(([serviceName, service]) => {
						const health = healthByService[serviceHealthKey(currentConfig.site, currentVmName, serviceName)];
						const status = health?.status ?? "unknown";
						const hasHealthCheck = Boolean(service.health_check);
						return (
							<div className="summary-row" key={serviceName}>
								<button className="summary-main" onClick={() => onOpenService({ site: currentConfig.site, vm: currentVmName, service: serviceName })}>
									<span className="summary-label-with-health">
										<span
											className={`service-health-dot inline ${hasHealthCheck ? status : "unknown"}`}
											title={healthTitle(health, hasHealthCheck)}
											aria-label={healthTitle(health, hasHealthCheck)}
										/>
										<span>Service: {serviceName}</span>
									</span>
									{devMode ? <small>{service.location}</small> : null}
								</button>
								{devMode ? (
									<>
										<button type="button" className="small-button" onClick={() => renameService(serviceName)}>
											Rename
										</button>
										<button type="button" className="small-button danger" onClick={() => deleteService(serviceName)}>
											Delete
										</button>
									</>
								) : null}
							</div>
						);
					})
				) : (
					<p className="muted">No services configured.</p>
				)}
			</div>
		</section>
	);
}
