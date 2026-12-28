import { EventBus } from "@codepiper/core";
import { Database } from "../packages/daemon/src/db/db";
import { SessionManager } from "../packages/daemon/src/sessions/sessionManager";

const [, , dir, failure] = process.argv;
if (!(dir && ["before", "after"].includes(failure ?? ""))) throw new Error("Invalid fixture");
const db = new Database(`${dir}/checkpoint.sqlite`);
await db.init();
const bus = new EventBus();
const manager = new SessionManager(db, bus);
const session = db.getSession("test");
if (!session) throw new Error("Missing checkpoint fixture");
manager.registerSession(session, { pid: 1, closed: false, write() {}, async kill() {} });
if (failure === "before") {
  db.updateTranscriptOffset = () => process.exit(91);
} else {
  bus.on("session:event", () => process.exit(92));
}
await manager.setTranscriptPath("test", `${dir}/events.jsonl`, db, bus);
process.exit(1);
