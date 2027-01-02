import { Alert, AlertActions, AlertContent, AlertDescription, AlertIcon } from "../../alert";
import { Button } from "../../button";
import { TriangleAlert } from "../../icons";
import { useText } from "../../text";
import "./install-hold.css";

export interface InstallHoldNoticeProps {
  until: number;
  version: string | null;
  busy: boolean;
  onCancel: () => void;
}

export function InstallHoldNotice(props: InstallHoldNoticeProps) {
  const { t, format } = useText();
  const time = () => format.date(new Date(props.until), { hour: "numeric", minute: "2-digit" });
  return (
    <Alert tone="warning" report={false} class="install-hold-notice" role="status">
      <AlertIcon>
        <TriangleAlert aria-hidden="true" />
      </AlertIcon>
      <AlertContent>
        <AlertDescription>
          {props.version
            ? t("update.installHold.version", { version: props.version, time: time() })
            : t("update.installHold.unnamed", { time: time() })}
        </AlertDescription>
      </AlertContent>
      <AlertActions>
        <Button type="button" size="sm" disabled={props.busy} onClick={() => props.onCancel()}>
          {t("update.installHold.cancel")}
        </Button>
      </AlertActions>
    </Alert>
  );
}
