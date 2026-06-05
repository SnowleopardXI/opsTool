import type { Selection, SiteConfig, VMConfig } from "../types";

interface Props {
  config?: SiteConfig;
  selection: Selection;
  dirty: boolean;
  onCreateSite: () => void;
  onChange: (config: SiteConfig) => void;
  onSave: () => void;
  onReload: () => void;
}

export function ConfigEditor({
  config,
  selection,
  dirty,
  onCreateSite,
  onChange,
  onSave,
  onReload,
}: Props) {
  if (!config) {
    return (
      <section className="panel">
        <div className="panel-title">Config</div>
        <p className="muted">Select a site or create a new one.</p>
        <button onClick={onCreateSite}>New Site</button>
      </section>
    );
  }

  const currentConfig: SiteConfig = config;
  const selectedVm = selection.vm ? currentConfig.vms[selection.vm] : undefined;
  const selectedService =
    selectedVm && selection.service ? selectedVm.services[selection.service] : undefined;

  function update(next: SiteConfig) {
    onChange({ ...next, vms: { ...next.vms } });
  }

  function updateVm(field: keyof VMConfig, value: string | number) {
    if (!selection.vm || !selectedVm) return;
    update({
      ...currentConfig,
      vms: {
        ...currentConfig.vms,
        [selection.vm]: { ...selectedVm, [field]: value },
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

  function updateServiceLocation(value: string) {
    if (!selection.vm || !selectedVm || !selection.service || !selectedService) return;
    update({
      ...currentConfig,
      vms: {
        ...currentConfig.vms,
        [selection.vm]: {
          ...selectedVm,
          services: {
            ...selectedVm.services,
            [selection.service]: { ...selectedService, location: value },
          },
        },
      },
    });
  }

  function updateAction(value: string) {
    if (!selection.vm || !selectedVm || !selection.service || !selectedService || !selection.action) return;
    update({
      ...currentConfig,
      vms: {
        ...currentConfig.vms,
        [selection.vm]: {
          ...selectedVm,
          services: {
            ...selectedVm.services,
            [selection.service]: {
              ...selectedService,
              actions: { ...selectedService.actions, [selection.action]: value },
            },
          },
        },
      },
    });
  }

  return (
    <section className="panel">
      <div className="panel-title">
        Config
        <span className={dirty ? "status dirty" : "status"}>{dirty ? "Unsaved" : "Saved"}</span>
      </div>
      <div className="button-row">
        <button onClick={onCreateSite}>New Site</button>
        <button className="primary" onClick={onSave} disabled={!dirty}>
          Save JSON
        </button>
        <button onClick={onReload}>Reload JSON</button>
      </div>

      <div className="form-grid">
        <label>
          Site
          <input value={currentConfig.site} readOnly />
        </label>
        {selectedVm ? (
          <>
            <label>
              VM IP
              <input value={selectedVm.ip} onChange={(event) => updateVm("ip", event.target.value)} />
            </label>
            <label>
              SSH Port
              <input
                type="number"
                value={selectedVm.port}
                onChange={(event) => updateVm("port", Number(event.target.value))}
              />
            </label>
            <label>
              SSH User
              <input value={selectedVm.user} onChange={(event) => updateVm("user", event.target.value)} />
            </label>
            <label>
              Password
              <input
                type="password"
                value={selectedVm.password ?? ""}
                onChange={(event) => updateVm("password", event.target.value)}
              />
            </label>
            <label className="full-width">
              SSH Key
              <div className="key-upload-row">
                <span className={selectedVm.key ? "key-status configured" : "key-status"}>
                  {selectedVm.key ? "Configured" : "Not Configured"}
                </span>
                <input
                  type="file"
                  onChange={(event) => {
                    void uploadVmKey(event.target.files?.[0]);
                    event.target.value = "";
                  }}
                />
                <button type="button" onClick={() => updateVm("key", "")} disabled={!selectedVm.key}>
                  Clear Key
                </button>
              </div>
            </label>
          </>
        ) : null}
        {selectedService ? (
          <label className="full-width">
            Service Location
            <input value={selectedService.location} onChange={(event) => updateServiceLocation(event.target.value)} />
          </label>
        ) : null}
        {selectedService && selection.action ? (
          <label className="full-width">
            Bash Action
            <textarea
              value={selectedService.actions[selection.action] ?? ""}
              onChange={(event) => updateAction(event.target.value)}
              rows={8}
            />
          </label>
        ) : null}
      </div>
    </section>
  );
}
