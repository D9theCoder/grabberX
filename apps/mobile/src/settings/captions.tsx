import { captionFillText } from "@grabberx/shared/lib/caption-fill";
import { act, fetchCaptionFill } from "../core/api";
import { useLibrary } from "../state/library-context";
import { useAct, usePc } from "../state/use-pc";
import { SecondaryButton } from "../ui/controls";
import { Row } from "../ui/group";

const RUNNING_POLL_MS = 2000;

/** Get captions on the PC, and how far it is. Nothing for a PC that is too old to. */
export function CaptionFillRow() {
  const { access } = useLibrary();
  const pc = usePc("captions", fetchCaptionFill, (data) => (data?.running ? RUNNING_POLL_MS : null));
  const { busy, message, perform } = useAct();
  const fill = pc.data;
  if (fill === null) return null;
  const running = fill?.running === true;

  async function press() {
    await perform("captions", (session) => act(session, { action: running ? "captions.stop" : "captions.get" }));
    await pc.reload();
  }

  return (
    <Row
      label="Captions of older posts"
      hint={message?.text ?? (fill ? captionFillText(fill) : (pc.error ?? "Looking at your accounts…"))}
      tone={message?.danger ? "danger" : undefined}
    >
      <SecondaryButton
        label={running ? "Stop" : "Get captions"}
        disabled={!fill || busy !== null || !access.canDownload || (!running && fill.left === 0)}
        onPress={() => void press()}
      />
    </Row>
  );
}
