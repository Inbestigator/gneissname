import type { Params } from "@dressed/matcher";
import { type ComponentInteraction, Container } from "@dressed/react";
import { createMessage, modifyChannel } from "dressed";
import { openTicket } from "@/bot/components/selects/ticket-open";
import { cache } from "@/db";

export const pattern = "ticket-:action(close|open){-:ticketName{-:message}{@:staff((&?\\d+,?)*)}}";

export default async function ticketButton(interaction: ComponentInteraction, args: Params<typeof pattern>) {
  if (args.action === "open") {
    const { ticketName = "Unknown", message, staff } = args;
    const thread = await openTicket(interaction.user, ticketName, message, staff?.split(","));
    await interaction.reply(`<#${thread.id}>`, { ephemeral: true });
  } else if (args.action === "close") {
    await Promise.all([
      interaction.update(
        <Container>
          ### Ticket closed{"\n"}
          Closed by {interaction.user.username}
        </Container>,
      ),
      cache.listTickets.clear(),
      createMessage(interaction.channel.id, `> Closed by ${interaction.user.username}`).then(() =>
        modifyChannel(interaction.channel.id, {
          name: `[Solved] ${interaction.channel.name}`,
          archived: true,
          locked: true,
        }),
      ),
    ]);
  }
}
