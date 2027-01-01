import type { Bot } from "@livingbot/contracts";
import { TodoBoard } from "../components/todo-board";

type TodoBot = Pick<Bot, "id" | "name" | "color" | "avatarSet">;

/** The right-panel to-do tab: the same board as the chat popover, with room to breathe. */
export function ScratchpadSection({ bot, active = true }: { bot: TodoBot; active?: boolean }) {
  return (
    <div className="lb-todo lb-todo-panel" data-testid="bot-scratchpad">
      <TodoBoard bot={bot} open={active} />
    </div>
  );
}
