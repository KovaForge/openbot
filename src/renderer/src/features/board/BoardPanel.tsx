import { createMemo } from "solid-js";
import { useAgents } from "../agents/agents-context";
import { useChannels } from "../channels/channels-context";
import { useWindowPage } from "../window/window-page-context";
import { BoardView } from "./BoardView";
import { desktopBoardPort } from "./board-port";

export function BoardPanel(props: { serverId: string }) {
  const { agentList } = useAgents();
  const channels = useChannels();
  const windowPage = useWindowPage();
  const port = desktopBoardPort();

  const channelOptions = createMemo(() =>
    channels.state.channels
      .filter((channel) => !channel.archived)
      .map((channel) => ({ id: channel.id, title: channel.name.trim() || channel.title.trim() || channel.id })),
  );

  const agentOptions = createMemo(() => agentList().map((agent) => ({ id: agent.id, name: agent.name })));

  return (
    <div class="board-window-page">
      <BoardView
        serverId={props.serverId}
        port={port}
        channels={channelOptions()}
        agents={agentOptions()}
        onOpenChannel={(channelId) => {
          windowPage.showAgents();
          void channels.open(channelId);
        }}
      />
    </div>
  );
}
