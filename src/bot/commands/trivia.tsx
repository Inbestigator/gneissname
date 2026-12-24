import { hash } from "node:crypto";
import {
  ActionRow,
  Button,
  type CommandInteraction,
  Container,
  createMessage,
  editMessage,
  MenuActionItem,
  OverflowMenu,
  OverflowMenuGroup,
  Section,
  Separator,
} from "@dressed/react";
import type { Answer, Trivia } from "@prisma/client";
import abseil from "abseil";
import type { APIMessage } from "discord-api-types/v10";
import divise from "divise";
import { type CommandConfig, deleteAppEmoji, editMessage as dressedEditMessage, TextDisplay } from "dressed";
import { getSuggestPromptId } from "@/bot/components/buttons/trivia/guess";
import { prisma, redis } from "@/db";

export const config = {
  description: "Gives a random trivia question",
  contexts: ["Guild"],
} satisfies CommandConfig;

export interface TriviaResponse {
  answerId: string;
  isCorrect: boolean;
  userId: string;
  timestamp: number;
  emoji: string;
}

export interface TriviaSession {
  game: Trivia & { answers: Answer[] };
  correct: { id: string; text: string; hashed: string };
  messageId: string;
  channelId: string;
  replaceableAt: number;
}

export async function getTriviaSession(): Promise<{
  session?: TriviaSession;
  responses: TriviaResponse[];
}> {
  const [sessionJson, keys] = await Promise.all([redis.get("currentTrivia"), redis.keys("trivia-response:*")]);
  const responses = keys.length ? (await redis.mGet(keys)).map((v) => JSON.parse(v ?? "")) : [];
  if (!sessionJson) return { responses };
  return { session: JSON.parse(sessionJson), responses };
}

function shuffle<T extends unknown[]>(array: T): T {
  const result = array.slice();
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result as T;
}

async function getNextGame(): Promise<TriviaSession["game"] & { next: () => Promise<void> }> {
  async function fetchNext(list: (number | TriviaSession["game"])[]) {
    if (list.length === 0) {
      const games = await prisma.trivia.findMany({ select: { id: true } });
      list = shuffle(games.map((g) => g.id));
    }
    const next = list.pop();
    if (typeof next !== "number") return;
    const nextGame = await redis.get(`trivia-game:${next}`);
    if (nextGame) {
      list.push(JSON.parse(nextGame));
    } else {
      const game = await prisma.trivia.findFirstOrThrow({ where: { id: next }, include: { answers: true } });
      await redis.set(`trivia-game:${next}`, JSON.stringify(game), {
        expiration: { type: "EX", value: 5 * 24 * 60 * 60 },
      });
      list.push(game);
    }
    await redis.set("trivia-order", JSON.stringify(list));
    return list;
  }
  const listJson = (await redis.get("trivia-order")) ?? JSON.stringify(await fetchNext([]));
  const list = JSON.parse(listJson);
  const game = list.pop();
  return { ...game, next: () => fetchNext(list) };
}

export const sessionLink = (session: TriviaSession) =>
  `https://discord.com/channels/750062409364013159/${session.channelId}/${session.messageId}`;

export default async function trivia(interaction: CommandInteraction) {
  const [{ session: currentSession, responses }] = await Promise.all([
    getTriviaSession(),
    interaction.deferReply({ ephemeral: true }),
  ]);
  if (currentSession && currentSession.replaceableAt > Date.now() && responses.length < 10) {
    return interaction.editReply(
      <>
        There is already a trivia game in progress!{"\n"}
        -# Replaceable &lt;t:{Math.round(currentSession.replaceableAt / 1000)}:R&gt;
        <ActionRow>
          <Button url={sessionLink(currentSession)} label="See trivia" />
        </ActionRow>
      </>,
    );
  } else if (currentSession) {
    const multi = redis.multi();

    multi.del("currentTrivia");
    for (const response of responses) {
      multi.del(`trivia-response:${response.userId}`);
    }

    try {
      await multi
        .exec()
        .then(() =>
          editMessage(
            currentSession.channelId,
            currentSession.messageId,
            <TriviaGame
              game={currentSession.game}
              correctHash={currentSession.correct.hashed}
              responses={responses}
              isArchived
            />,
          ),
        );
    } catch {}
  }

  const game = await getNextGame();

  if (!game) return interaction.editReply("Error starting trivia game!");

  const answers = game.answers.toSorted(() => Math.random() - 0.5);
  const correct = answers.find((a) => a.correct) ?? { id: "", text: "" };
  const correctHash = hash("sha1", correct.id, "hex").slice(0, 8);
  const session: TriviaSession = {
    game: { ...game, answers },
    channelId: interaction.channel.id,
    messageId: "null",
    correct: { id: correct.id, text: correct.text, hashed: correctHash },
    replaceableAt: Date.now() + 15 * 6e4,
  };

  const [message] = await Promise.all([
    createMessage(interaction.channel.id, <TriviaGame game={session.game} correctHash={correctHash} responses={[]} />),
    redis.set("currentTrivia", JSON.stringify(session)),
    interaction.editReply("Question sent!"),
  ]);

  session.messageId = message.id;

  return Promise.all([
    redis.set("currentTrivia", JSON.stringify(session)),
    game.next(),
    ...responses.map((r) => deleteAppEmoji(r.emoji)),
  ]);
}

export function TriviaGame({
  game,
  correctHash,
  responses,
  isArchived,
}: Readonly<{
  game: TriviaSession["game"];
  correctHash: string;
  responses: TriviaResponse[];
  isArchived?: boolean;
}>) {
  return (
    <Container>
      ## Trivia!{"\n"}
      {game.question}
      <ActionRow>
        {game.answers.map((answer) => (
          <Button
            key={answer.id}
            emoji={{ name: answer.emoji }}
            custom_id={`guess-${correctHash}-${answer.id}`}
            label={answer.text}
            style="Secondary"
          />
        ))}
      </ActionRow>
      <Separator />
      <Section
        accessory={
          <OverflowMenu>
            <OverflowMenuGroup>
              <ResponsesItem responses={responses} answerIds={game.answers.map((a) => a.id)} />
              <MenuActionItem emoji={{ name: "🗳️" }} custom_id="suggest" label="Suggest a question" />
              {game.explanation.endsWith("please suggest one!") && (
                <MenuActionItem
                  emoji={{ name: "💡" }}
                  custom_id={getSuggestPromptId(game)}
                  label="Suggest an explanation"
                  description="This question has no explanation yet"
                />
              )}
            </OverflowMenuGroup>
          </OverflowMenu>
        }
      >
        ##{" "}
        {responses
          .sort((a, b) => Number(b.isCorrect) - Number(a.isCorrect) || a.timestamp - b.timestamp)
          .map((r) => `<:${r.userId}_${r.isCorrect ? "" : "in"}correct:${r.emoji}>`)}
        {"⚫".repeat(10 - responses.length)}
      </Section>
      {isArchived && "-# This trivia has expired. However, you can still respond"}
    </Container>
  );
}

function ResponsesItem({ responses, answerIds }: Readonly<{ responses: TriviaResponse[]; answerIds: string[] }>) {
  const counts = divise(responses, "answerId");
  return (
    <MenuActionItem
      emoji={{ name: "📊" }}
      custom_id={`trivia-details-${answerIds.map((id) => counts[id].length || 0).join("-")}`}
      label="Open responses"
      disabled={responses.length === 0}
    />
  );
}

export function markArchived(message: APIMessage) {
  const { channel_id, components = [], id } = message;
  const container = abseil(components).initial("Container");
  if (!container.child("Section").last("Section")?.next("TextDisplay")) {
    container.value.components.push(TextDisplay("-# This trivia has expired. However, you can still respond"));
    return dressedEditMessage(channel_id, id, { components });
  }
}
