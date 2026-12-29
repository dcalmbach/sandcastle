import { once } from "node:events";
import { rm } from "node:fs/promises";
import { connect, createServer } from "node:net";
import type { Server } from "node:net";
import path from "node:path";

const socketIn = (home: string): string => path.join(home, "factory.sock");

const listen = async (socket: string): Promise<Server> => {
  const server = createServer((peer) => {
    peer.destroy();
  });
  server.listen(socket);
  // Rejects when the server emits "error" first.
  await once(server, "listening");
  return server;
};

const answers = async (socket: string): Promise<boolean> => {
  const client = connect(socket);
  try {
    await once(client, "connect");
    return true;
  } catch {
    return false;
  } finally {
    client.destroy();
  }
};

/** Whether a factory runs on this machine, as a service or by hand. */
export const isRunning = async (home: string): Promise<boolean> =>
  answers(socketIn(home));

/**
 * Makes this the only factory on the machine: a second one would take the
 * first one's running job for a leftover. A socket rather than a pid file,
 * because after a reboot another process can have the old pid.
 */
export const lockMachine = async (home: string): Promise<Server> => {
  const socket = socketIn(home);
  try {
    return await listen(socket);
  } catch (error) {
    const inUse =
      error instanceof Error && "code" in error && error.code === "EADDRINUSE";
    if (!inUse) {
      throw error;
    }
  }
  if (await answers(socket)) {
    throw new Error(`Another factory is already running (${socket}).`);
  }
  await rm(socket, { force: true });
  return listen(socket);
};
