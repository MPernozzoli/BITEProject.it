import { createMessageActionHandler } from "@pynkstudio/mailapp/node";
import { mailContext } from "../../src/server/mail.js";
import { withErrorReport } from "../../src/server/error-report.js";

export default withErrorReport(createMessageActionHandler(mailContext));
