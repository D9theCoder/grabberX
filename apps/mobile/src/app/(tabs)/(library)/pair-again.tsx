import { router } from "expo-router";
import { useLibrary } from "../../../state/library-context";
import { useHideTabs } from "../../../ui/tab-space";
import { PairForm } from "../../pair";

/**
 * For a phone paired before grabberX used HTTPS (ADR-18): a new code from the same PC moves it to a secure connection,
 * keeping everything saved on the phone.
 */
export default function PairAgainScreen() {
  const { pairAgain } = useLibrary();
  useHideTabs(true);
  return (
    <PairForm
      title="Pair again"
      intro="In grabberX on the PC, open Settings, then Phones, and choose Pair a phone. Scan the code with the same PC this phone is paired with. What the phone has saved stays."
      onPair={async (link) => {
        await pairAgain(link);
        router.back();
      }}
    />
  );
}
