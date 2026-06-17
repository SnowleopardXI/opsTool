import type { Selection, SiteConfig, VMConfig } from "../types";

interface Props {
	config?: SiteConfig;
	selection: Selection;
	devMode: boolean;
	onChange: (config: SiteConfig) => void;
	onOpenService: (selection: Required<Pick<Selection, "site" | "vm" | "service">>) => void;
	onRenameVm: (oldName: string, newName: string) => void;
	onDeleteVm: (vmName: string) => void;
	onRenameService: (vmName: string, oldName: string, newName: string) => void;
	onDeleteService: (vmName: string, serviceName: string) => void;
}

export function VmDetail({
	config,
	selection,
	devMode,
	onChange,
	onOpenService,
	onRenameVm,
	onDeleteVm,
	onRenameService,
	onDeleteService,
}: Props) {
	const selectedVm = selection.vm ? config?.vms[selection.vm] : undefined;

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

	function updateVm(field: keyof VMConfig, value: string | number) {
		onChange({
			...currentConfig,
			vms: {
				...currentConfig.vms,
				[currentVmName]: { ...currentVm, [field]: value },
			},
		});
	}

	async function uploadVmKey(file: File | undefined) {
		if (!file) return;
		const buffer = await file.arrayBuffer();
		const bytes = new Uint8Array(buffer);
		let binary = "";
		const chunkSize = 0x8000;
		for (let index = 0; index < bytes.length; index += chunkSize) {
			binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
		}
		updateVm("key", btoa(binary));
	}

	function addService() {
		const name = prompt("Service name");
		if (!name) return;
		if (currentVm.services[name]) {
			alert(`Service "${name}" already exists.`);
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

	function renameVm() {
		const name = prompt("New VM name", currentVmName);
		if (!name || name === currentVmName) return;
		onRenameVm(currentVmName, name);
	}

	function renameService(serviceName: string) {
		const name = prompt("New service name", serviceName);
		if (!name || name === serviceName) return;
		onRenameService(currentVmName, serviceName, name);
	}

	return (
		<section className="panel detail-panel">
			<div className="panel-title">
				VM: {currentVmName}
				{devMode ? (
					<div className="title-actions">
						<span className="service-context">{currentConfig.site}</span>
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
					</div>
				)}
			</div>

			{devMode ? (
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
							<span className={currentVm.key ? "key-status configured" : "key-status"}>
								{currentVm.key ? "Configured" : "Not Configured"}
							</span>
							<input
								type="file"
								onChange={(event) => {
									void uploadVmKey(event.target.files?.[0]);
									event.target.value = "";
								}}
							/>
							<button type="button" onClick={() => updateVm("key", "")} disabled={!currentVm.key}>
								Clear Key
							</button>
						</div>
					</label>
				</div>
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
					Object.entries(currentVm.services).map(([serviceName, service]) => (
						<div className="summary-row" key={serviceName}>
							<button className="summary-main" onClick={() => onOpenService({ site: currentConfig.site, vm: currentVmName, service: serviceName })}>
								<span>Service: {serviceName}</span>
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
					))
				) : (
					<p className="muted">No services configured.</p>
				)}
			</div>
		</section>
	);
}
