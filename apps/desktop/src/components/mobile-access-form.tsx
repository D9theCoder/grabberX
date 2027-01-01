"use client";

import { useEffect, useState } from "react";
import {
  createPairingOfferAction,
  renameDeviceAction,
  revokeAllDevicesAction,
  revokeDeviceAction,
  setDevicePermissionAction,
  setMobileAccessAction,
} from "@/app/settings/mobile-actions";
import { BackIcon, ChevronIcon, PhoneIcon } from "@/components/icons";
import { DraftRow, SwitchRow, useAction } from "@/components/setting-fields";
import { Alert } from "@/components/ui/alert";
import { Button, SwapLabel } from "@/components/ui/button";
import { Group, Row } from "@/components/ui/group";
import { Notice } from "@/components/ui/notice";
import { Select } from "@/components/ui/select";
import { Sheet } from "@/components/ui/sheet";
import type { DeviceInfo, DevicePermission } from "@/server/mobile/devices";
import type { MobileStatus, PairingOffer } from "@/server/mobile/service";
import { momentLabel } from "@grabberx/shared/lib/history-groups";
import type { ActionResult } from "@grabberx/shared/lib/spec";

/** Why a phone has to pair again, or null when it doesn't (ADR-18). */
function needsPairing(device: DeviceInfo): string | null {
  if (device.expired) return "This phone wasn't used for 90 days, so it was signed out. Remove it, then pair it again.";
  if (!device.secure) {
    return "This phone was paired before grabberX used a secure connection, and it gets no Google Drive access. Update grabberX on the phone and choose Pair again there. What it has saved stays.";
  }
  return null;
}

const AUTO_OFF_OPTIONS = [
  { value: "0", label: "Never" },
  { value: "1", label: "1 hour" },
  { value: "8", label: "8 hours" },
];

const PERMISSIONS: ReadonlyArray<{ key: DevicePermission; label: string; hint: string; info?: string }> = [
  { key: "canDownload", label: "Can start downloads", hint: "Queue downloads into your library on this PC." },
  { key: "canFavorite", label: "Can change favorites", hint: "Add and remove favorites in your library." },
  { key: "canManageRuns", label: "Can manage runs and history", hint: "Stop runs, clear the queue, delete runs from History." },
  { key: "canManageFiles", label: "Can delete and rename", hint: "Move files to the Recycle Bin and rename accounts." },
  { key: "canAddFiles", label: "Can add folders and files", hint: "Make folders and copy files into your library." },
  {
    key: "canChangeSettings",
    label: "Can change settings",
    hint: "Change cookies, defaults, updates, limits and Google Drive.",
    info: "Paths, pairing and these switches stay on this PC.",
  },
  {
    key: "canUseDrive",
    label: "Can view Google Drive away from the PC",
    hint: "Sends it your Google sign-in and keys. Only your own phone.",
    info: "With the sign-in and the encryption keys it can open your files on Drive when this PC is off.",
  },
];

const FIREWALL_COMMAND = (port: number) =>
  `netsh advfirewall firewall add rule name="grabberX mobile" dir=in action=allow protocol=TCP localport=${port} profile=private`;

const preferredAddress = (status: MobileStatus) =>
  (status.addresses.find((entry) => entry.kind === "tailnet") ?? status.addresses[0])?.address;

function LocalTime({ iso }: { iso: string }) {
  const [text, setText] = useState("");
  useEffect(() => {
    // Formatting waits for the browser so the server's time zone and locale cannot cause a hydration mismatch.
    setText(momentLabel(new Date(iso), new Date()));
  }, [iso]);
  return <>{text}</>;
}

/** Settings → Phones: sharing, the paired phones, one page per phone, and the pairing sheet. */
export function MobileAccessForm({ initial }: { initial: MobileStatus }) {
  const [status, setStatus] = useState(initial);
  const [autoOff, setAutoOff] = useState("0");
  const [address, setAddress] = useState(preferredAddress(initial) ?? "");
  const [offer, setOffer] = useState<PairingOffer | null>(null);
  const [openDevice, setOpenDevice] = useState<string | null>(null);
  const [pairing, setPairing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [removingAll, setRemovingAll] = useState(false);
  const { busy, error, setError, run } = useAction();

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
    run(
      () => setMobileAccessAction({ enabled: next, autoOffHours: Number(autoOff), forget: false }),
      (data) => {
        setStatus(data);
        const preferred = preferredAddress(data);
        if (next && preferred && !data.addresses.some((entry) => entry.address === address)) setAddress(preferred);
        if (!next) setOffer(null);
      },
    );
  }

  const updateDevices = (action: () => Promise<ActionResult<MobileStatus>>) => run(action, setStatus);

  const device = status.devices.find((entry) => entry.id === openDevice);

  if (device) {
    return (
      <div key={device.id} className="motion-fade-in flex flex-col gap-4">
        <button type="button" onClick={() => setOpenDevice(null)} className="flex items-center gap-0.5 self-start text-link hover:underline">
          <BackIcon strokeWidth={2.25} className="size-3.5" />
          Phones
        </button>
        <Group>
          <DraftRow
            wide
            label="Phone name"
            value={device.label}
            maxLength={40}
            enter="leave"
            onCommit={(label) => {
              if (label.trim() === "" || label.trim() === device.label) return false;
              updateDevices(() => renameDeviceAction(device.id, label));
              return undefined;
            }}
          />
          {(["createdAt", "lastSeenAt"] as const).map((key) => (
            <Row key={key} label={key === "createdAt" ? "Paired" : "Last seen"}>
              <span className="text-ink-2">
                <LocalTime iso={device[key]} />
              </span>
            </Row>
          ))}
        </Group>
        {needsPairing(device) ? <Notice tone="warning">{needsPairing(device)}</Notice> : null}
        <Group
          title="This phone may"
          info="With everything off it can only browse and save files. Turning off Google Drive takes the sign-in and keys off the phone the next time it connects. If the phone is lost, also remove grabberX's access in your Google Account."
        >
          {PERMISSIONS.map(({ key, label, hint, info }) => (
            <SwitchRow
              key={key}
              label={label}
              hint={hint}
              info={info}
              checked={device[key]}
              disabled={busy}
              onChange={(next) => updateDevices(() => setDevicePermissionAction(device.id, key, next))}
            />
          ))}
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
        <SwitchRow
          label="Share the gallery on my network"
          info="Phones stay read-only unless you allow more. While this is off, nothing listens on the network."
          checked={on}
          disabled={busy}
          onChange={toggle}
          hint={
            on
              ? "Phones on this network can browse and save files."
              : status.devices.length > 0
                ? "Paired phones can't connect."
                : undefined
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

      <Group title="Paired phones">
        {status.devices.length === 0 ? <Row label={<span className="text-ink-2">No phone is paired.</span>} /> : null}
        {status.devices.map((entry) => {
          const allowed = PERMISSIONS.filter(({ key }) => entry[key]).length;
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
                  {needsPairing(entry) ? "Pair this phone again" : <>Last seen <LocalTime iso={entry.lastSeenAt} /></>}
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
          <button type="button" onClick={() => setPairing(true)} className="min-h-11.5 w-full px-3.5 text-left text-link">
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
          <Group>
            <Row label="Address the phone will use" hint={hasTailnet ? "The Tailscale address works at home and away." : undefined}>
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
          {offer ? (
            <div
              role="img"
              aria-label="QR code for pairing a phone"
              className="motion-fade-in size-52 flex-none rounded-lg bg-white p-2 [&>svg]:size-full"
              dangerouslySetInnerHTML={{ __html: offer.svg }}
            />
          ) : (
            <div aria-hidden="true" className="flex size-52 flex-none items-center justify-center rounded-lg bg-sunken">
              <PhoneIcon className="size-10 text-ink-3" />
            </div>
          )}
          <p className="m-0 min-h-8 text-small text-ink-2">
            {offer
              ? `Scan this with the grabberX app on the phone. It works once and stops working at ${new Date(offer.expiresAt).toLocaleTimeString([], { timeStyle: "short" })}.`
              : null}
          </p>
          <div className="min-h-4 w-full">
            {offer ? (
              <details className="w-full text-left text-small text-ink-2">
                <summary className="cursor-pointer text-center text-link">Use a link instead</summary>
                <p className="mt-2 mb-1">Paste it into the grabberX app. Anyone who has it before it expires can pair, so don&apos;t share it.</p>
                <code data-testid="pairing-link" className="block rounded-md bg-sunken p-2 break-all text-ink">
                  {offer.url}
                </code>
              </details>
            ) : null}
          </div>
        </div>

        <Button
          variant={offer ? "secondary" : "primary"}
          size="lg"
          className="self-center"
          onClick={() => run(() => createPairingOfferAction(address), setOffer)}
          loading={busy}
        >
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
