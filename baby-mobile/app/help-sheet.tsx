import { OverPage } from "../components/over-page";
import { HelpPage } from "./help";

/** Help over a log form. A page pushed from a sheet has no title and no way to close it, or never draws at all (iOS 18.5). */
export default function HelpSheet() {
  return <OverPage.Provider value><HelpPage over /></OverPage.Provider>;
}
