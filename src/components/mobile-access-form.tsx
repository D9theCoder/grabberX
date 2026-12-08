"use client";

import { useEffect, useState, useTransition } from "react";
import {
  createPairingOfferAction,
  renameDeviceAction,
  revokeAllDevicesAction,
  revokeDeviceAction,
  setDeviceDownloadPermissionAction,
  setDeviceFavoritePermissionAction,
  setDevicePermissionAction,
  setMobileAccessAction,
} from "@/app/settings/mobile-actions";
import { BackIcon, ChevronIcon, PhoneIcon } from "@/components/icons";
import { Alert } from "@/components/ui/alert";
import { Button, SwapLabel } from "@/components/ui/button";
import { Group, InputRow, Row } from "@/components/ui/group";
import { Notice } from "@/components/ui/notice";
import { Segmented } from "@/components/ui/segmented";
import { Select } from "@/components/ui/select";
import { Sheet } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import type { MobileStatus, PairingOffer } from "@/server/mobile/service";

const SWITCH_ROW = "min-h-11.5 px-3.5 py-2";

const AUTO_OFF_OPTIONS = [
  { value: "0", label: "Never" },
  { value: "1", label: "1 hour" },
  { value: "8", label: "8 hours" },
];

const FIREWALL_COMMAND = (port: number) =>
  `netsh advfirewall firewall add rule name="grabberX mobile" dir=in action=allow protocol=TCP localport=${port} profile=private`;

function LocalTime({ iso }: { iso: string }) {
  const [text, setText] = useState("");
  useEffect(() => {
    // Formatting waits for the browser so the server's time zone and locale cannot cause a hydration mismatch.
    setText(new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }));
  }, [iso]);
  return <>{text}</>;
}

/** Settings → Phones: sharing, the paired phones, one page per phone, and the pairing sheet. */
export function MobileAccessForm({ initial }: { initial: MobileStatus }) {
  const [status, setStatus] = useState(initial);
  const [autoOff, setAutoOff] = useState("0");
  const preferredAddress =
    initial.addresses.find((entry) => entry.kind === "tailnet")?.address ?? initial.addresses[0]?.address ?? "";
  const [address, setAddress] = useState(preferredAddress);
  const [offer, setOffer] = useState<PairingOffer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [protocol, setProtocol] = useState<"http" | "https">("http");
  const [openDevice, setOpenDevice] = useState<string | null>(null);
  const [pairing, setPairing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [removingAll, setRemovingAll] = useState(false);
  const [busy, startBusy] = useTransition();

  useEffect(() => {
    if (!offer) return;
    const wait = Math.max(0, offer.expiresAt - Date.now());
    const timer = setTimeout(() => setOffer(null), wait);
    return () => clearTimeout(timer);
  }, [offer]);

  const on = status.enabled && status.running;
  const noNetwork = status.addresses.length === 0;
  const hasTailnet = status.addresses.some((entry) => entry.kind === "tailnet");

  function toggle(next: boolean) {
    setError(null);
    startBusy(async () => {
      const result = await setMobileAccessAction({
        enabled: next,
        autoOffHours: Number(autoOff),
        forget: false,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setStatus(result.data);
      if (next && !result.data.addresses.some((entry) => entry.address === address)) {
        const preferred = result.data.addresses.find((entry) => entry.kind === "tailnet") ?? result.data.addresses[0];
        if (preferred) setAddress(preferred.address);
      }
      if (!next) setOffer(null);
    });
  }

  function showCode() {
    setError(null);
    startBusy(async () => {
      const result = await createPairingOfferAction(address);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setOffer(result.data);
    });
  }

  function updateDevices(action: () => Promise<{ ok: true; data: MobileStatus } | { ok: false; error: string }>) {
    setError(null);
    startBusy(async () => {
      const result = await action();
      if (!result.ok) setError(result.error);
      else setStatus(result.data);
    });
  }

  const device = status.devices.find((entry) => entry.id === openDevice);

  if (device) {
    return (
      <div key={device.id} className="motion-fade-in flex flex-col gap-4">
        <button type="button" onClick={() => setOpenDevice(null)} className="flex items-center gap-0.5 self-start text-accent hover:underline">
          <BackIcon strokeWidth={2.25} className="size-3.5" />
          Phones
        </button>
        <Group>
          <DeviceName label={device.label} onSave={(label) => updateDevices(() => renameDeviceAction(device.id, label))} />
          <Row label="Paired">
            <span className="text-ink-2">
              <LocalTime iso={device.createdAt} />
            </span>
          </Row>
          <Row label="Last seen">
            <span className="text-ink-2">
              <LocalTime iso={device.lastSeenAt} />
            </span>
          </Row>
        </Group>
        <Group title="This phone may" foot="With everything off it can only browse and save files.">
          <Switch
            className={SWITCH_ROW}
            label="Can start downloads"
            hint="Queue downloads into your library on this PC."
            checked={device.canDownload}
            disabled={busy}
            onChange={(next) => updateDevices(() => setDeviceDownloadPermissionAction(device.id, next))}
          />
          <Switch
            className={SWITCH_ROW}
            label="Can change favorites"
            hint="Add and remove favorites in your library."
            checked={device.canFavorite}
            disabled={busy}
            onChange={(next) => updateDevices(() => setDeviceFavoritePermissionAction(device.id, next))}
          />
          <Switch
            className={SWITCH_ROW}
            label="Can manage runs and history"
            hint="Stop or cancel any run, clear the queue, and delete runs from History."
            checked={device.canManageRuns}
            disabled={busy}
            onChange={(next) => updateDevices(() => setDevicePermissionAction(device.id, "canManageRuns", next))}
          />
          <Switch
            className={SWITCH_ROW}
            label="Can delete and rename"
            hint="Move files to the Recycle Bin on this PC and rename account folders."
            checked={device.canManageFiles}
            disabled={busy}
            onChange={(next) => updateDevices(() => setDevicePermissionAction(device.id, "canManageFiles", next))}
          />
          <Switch
            className={SWITCH_ROW}
            label="Can change settings"
            hint="Change cookies, defaults, automatic updates and offline sync. Paths, pairing and these switches stay on this PC."
            checked={device.canChangeSettings}
            disabled={busy}
            onChange={(next) => updateDevices(() => setDevicePermissionAction(device.id, "canChangeSettings", next))}
          />
        </Group>
        {error ? <Notice tone="danger">{error}</Notice> : null}
        <Button variant="danger" className="self-start" disabled={busy} onClick={() => setRemoving(true)}>
          Remove phone
        </Button>
        <Alert
          open={removing}
          title={`Remove ${device.label}?`}
          confirmLabel="Remove"
          busy={busy}
          onCancel={() => setRemoving(false)}
          onConfirm={() => {
            setRemoving(false);
            setOpenDevice(null);
            updateDevices(() => revokeDeviceAction(device.id));
          }}
        >
          It has to pair again to see your library.
        </Alert>
      </div>
    );
  }

  return (
    <>
      <Group>
        <Switch
          className={SWITCH_ROW}
          label="Share the gallery on my network"
          checked={on}
          disabled={busy}
          onChange={toggle}
          hint={
            on
              ? "Phones on this network can browse and save files. They stay read-only unless you allow more."
              : "Off. Nothing listens on the network."
          }
        />
        {!on ? (
          <Row label="Turn off automatically after">
            <Select label="Turn off automatically after" value={autoOff} onChange={setAutoOff} options={AUTO_OFF_OPTIONS} />
          </Row>
        ) : null}
      </Group>

      {error ? <Notice tone="danger">{error}</Notice> : null}
      {on && noNetwork ? (
        <Notice tone="warning" title="No network found">
          This PC has no private network address. Connect to Wi-Fi or Tailscale, then turn sharing off and on again.
        </Notice>
      ) : null}

      <Group
        title="Paired phones"
        foot={!on && status.devices.length > 0 ? "Sharing is off, so these phones can't connect until you turn it on." : undefined}
      >
        {status.devices.length === 0 ? <Row label={<span className="text-ink-2">No phone is paired.</span>} /> : null}
        {status.devices.map((entry) => {
          const allowed = [
            entry.canDownload,
            entry.canFavorite,
            entry.canManageRuns,
            entry.canManageFiles,
            entry.canChangeSettings,
          ].filter(Boolean).length;
          return (
            <button
              key={entry.id}
              type="button"
              onClick={() => {
                setError(null);
                setOpenDevice(entry.id);
              }}
              className="flex min-h-12.5 w-full items-center gap-3 px-3.5 py-2 text-left"
            >
              <PhoneIcon className="size-5 flex-none" />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{entry.label}</span>
                {/* One line: the date is filled in after mount and must not wrap into a second. */}
                <span className="block truncate text-small text-ink-2">
                  Last seen <LocalTime iso={entry.lastSeenAt} />
                </span>
              </span>
              <span className="flex flex-none items-center gap-1.5 text-ink-2">
                {allowed === 0 ? "View only" : `${allowed} ${allowed === 1 ? "permission" : "permissions"}`}
                <ChevronIcon strokeWidth={2} className="size-3" />
              </span>
            </button>
          );
        })}
        {on && !noNetwork ? (
          <button type="button" onClick={() => setPairing(true)} className="min-h-11.5 w-full px-3.5 text-left text-accent">
            Pair a phone
          </button>
        ) : null}
      </Group>

      {status.devices.length > 1 ? (
        <Button variant="danger" className="self-start" disabled={busy} onClick={() => setRemovingAll(true)}>
          Remove all phones
        </Button>
      ) : null}
      <Alert
        open={removingAll}
        title="Remove all phones?"
        confirmLabel="Remove all"
        busy={busy}
        onCancel={() => setRemovingAll(false)}
        onConfirm={() => {
          setRemovingAll(false);
          updateDevices(revokeAllDevicesAction);
        }}
      >
        Each one has to pair again to see your library.
      </Alert>

      <Sheet
        open={pairing && on && !noNetwork}
        title="Pair a phone"
        onClose={() => {
          setPairing(false);
          setOffer(null);
        }}
      >
        {status.addresses.length > 1 ? (
          <Group foot={hasTailnet ? "The Tailscale address works at home and away, so the phone keeps one offline cache." : undefined}>
            <Row label="Address the phone will use">
              <Select
                label="Address the phone will use"
                value={address}
                onChange={(value) => {
                  setAddress(value);
                  setOffer(null);
                }}
                options={status.addresses.map((entry) => ({
                  value: entry.address,
                  label: `${entry.address}${entry.kind === "tailnet" ? " (Tailscale)" : ""}`,
                }))}
              />
            </Row>
          </Group>
        ) : null}

        {/* The code's place is kept before there is one: showing it, or it expiring, must not move the button. */}
        <div className="flex flex-col items-center gap-3 text-center">
          <Segmented
            label="Connection mode"
            size="sm"
            value={protocol}
            onChange={(value) => setProtocol(value as "http" | "https")}
            options={[
              { value: "http", label: "HTTP (instant)" },
              { value: "https", label: "HTTPS (installable)" },
            ]}
          />
          {offer && protocol === "https" ? (
            <div className="flex flex-col gap-2 rounded-lg bg-sunken p-3 text-left text-small text-ink-2">
              <span className="font-medium text-ink">First time on this phone: trust this PC&apos;s certificate</span>
              <p className="m-0">
                Android needs trusted HTTPS to add the app to the home screen. Open <code className="break-all text-ink">{offer.caCertUrl}</code>{" "}
                on the phone to download <code className="text-ink">grabberX-root-ca.crt</code>, then install it in{" "}
                <strong className="font-medium text-ink">Settings → Security → Encryption &amp; credentials → Install a certificate → CA certificate</strong>.
              </p>
              <details>
                <summary className="cursor-pointer text-accent">Show a QR code for the certificate</summary>
                <div
                  role="img"
                  aria-label="QR code for the Root CA certificate"
                  className="mt-2 size-40 rounded-md bg-white p-2 [&>svg]:size-full"
                  dangerouslySetInnerHTML={{ __html: offer.caCertSvg }}
                />
              </details>
            </div>
          ) : null}
          {offer ? (
            <div
              role="img"
              aria-label="QR code for pairing a phone"
              className="motion-fade-in size-52 flex-none rounded-lg bg-white p-2 [&>svg]:size-full"
              dangerouslySetInnerHTML={{ __html: protocol === "https" ? offer.httpsSvg : offer.svg }}
            />
          ) : (
            <div aria-hidden="true" className="flex size-52 flex-none items-center justify-center rounded-lg bg-sunken">
              <PhoneIcon className="size-10 text-ink-3" />
            </div>
          )}
          <p className="m-0 min-h-8 text-small text-ink-2">
            {offer
              ? `Scan this with the phone's camera. It works once and stops working at ${new Date(offer.expiresAt).toLocaleTimeString([], { timeStyle: "short" })}.`
              : null}
          </p>
          <div className="min-h-4 w-full">
            {offer ? (
              <details className="w-full text-left text-small text-ink-2">
                <summary className="cursor-pointer text-center text-accent">Use a link instead</summary>
                <p className="mt-2 mb-1">Open it on the phone. Anyone who has it before it expires can pair, so don&apos;t share it.</p>
                <code data-testid="pairing-link" className="block rounded-md bg-sunken p-2 break-all text-ink">
                  {protocol === "https" ? offer.httpsUrl : offer.url}
                </code>
              </details>
            ) : null}
          </div>
        </div>

        <Button variant={offer ? "secondary" : "primary"} size="lg" className="self-center" onClick={showCode} loading={busy}>
          <SwapLabel others={["Show code", "Make a new code"]}>{offer ? "Make a new code" : "Show code"}</SwapLabel>
        </Button>
        {error ? <Notice tone="danger">{error}</Notice> : null}

        <details className="text-small text-ink-2">
          <summary className="cursor-pointer">Phone can&apos;t connect?</summary>
          <p className="mt-2 mb-1">
            Windows Firewall may block port {status.port}, especially on a network marked Public. Run this once in an administrator
            PowerShell, or mark the Wi-Fi as Private:
          </p>
          <code className="block rounded-md bg-sunken p-2 break-all text-ink">{FIREWALL_COMMAND(status.port)}</code>
        </details>
      </Sheet>
    </>
  );
}

function DeviceName({ label, onSave }: { label: string; onSave: (label: string) => void }) {
  const [draft, setDraft] = useState(label);
  useEffect(() => setDraft(label), [label]);
  return (
    <InputRow
      wide
      label="Phone name"
      value={draft}
      maxLength={40}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => {
        if (draft.trim() !== "" && draft.trim() !== label) onSave(draft);
        else setDraft(label);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
      }}
    />
  );
}
