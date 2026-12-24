import type { CommandInteraction } from "@dressed/react";
import type { CommandConfig } from "dressed";
import { Suspense } from "react";
import { procrastinate } from "@/bot/utils";
import { cache } from "@/db";

export const config = {
  description: "View your current social credit score",
} satisfies CommandConfig;

export default function credit(interaction: CommandInteraction) {
  const userPromise = cache.getDBUser(interaction.user.id);
  return procrastinate(
    userPromise,
    interaction.reply(
      <>
        Your current social credit is **
        <Suspense fallback="…">{userPromise.then((u) => u.credit.toLocaleString())}</Suspense>**!
      </>,
      { ephemeral: true },
    ),
  );
}
