import { displayText } from "../analysis-text";
import { Link } from "../Link";
import { HOME_PATH } from "../navigation";

export interface Account {
  displayName: string;
  onSignOut: () => void;
  signOutFailed: boolean;
}

/** The last entries of the menu, the same on every page of a project. */
export const AccountLinks = ({ displayName, onSignOut, signOutFailed }: Account) => (
  <>
    <Link className="dp-button" to={HOME_PATH}>
      Your analyses
    </Link>
    <button
      className="dp-button"
      onClick={onSignOut}
      title={`Signed in as ${displayText(displayName)}`}
      type="button"
    >
      Sign out
    </button>
    {signOutFailed && <p role="alert">Sign-out failed. Please try again.</p>}
  </>
);
