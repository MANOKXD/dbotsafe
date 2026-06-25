const fs = require('fs');
const path = require('path');
const { REST, Routes } = require('discord.js');
const config = require('../config');

function loadCommands(client) {
  const commandsDir = path.join(__dirname, '../commands');
  const commandFiles = fs.readdirSync(commandsDir).filter(file => file.endsWith('.js') && file !== '.gitkeep');

  for (const file of commandFiles) {
    const command = require(path.join(commandsDir, file));
    if (command?.data?.name) {
      client.commands.set(command.data.name, command);
    }
  }
}

async function registerCommands(client) {
  if (!config.token) {
    console.warn('DISCORD_TOKEN is not set; skipping slash command registration.');
    return;
  }

  const rest = new REST({ version: '10' }).setToken(config.token);
  const clientId = client.application?.id || config.clientId;

  if (!clientId) {
    console.warn('CLIENT_ID is not set; skipping slash command registration.');
    return;
  }

  const slashCommands = [];

  for (const command of client.commands.values()) {
    try {
      const payload = command.data?.toJSON?.();
      if (payload?.name) {
        slashCommands.push(payload);
      }
    } catch (error) {
      console.error(`Failed to serialize slash command ${command.data?.name || 'unknown'}:`, error.message);
    }
  }

  if (!slashCommands.length) {
    console.warn('No slash commands were available for registration.');
    return;
  }

  // Attempt guild-scoped registration first (instant propagation), then fall
  // back to global registration if the bot lacks access to the target guild.
  if (config.guildId) {
    try {
      await rest.put(Routes.applicationGuildCommands(clientId, config.guildId), { body: slashCommands });
      console.log(`Registered ${slashCommands.length} slash command(s) to guild ${config.guildId}`);
      return;
    } catch (guildError) {
      const httpStatus = guildError?.status;
      const apiCode = guildError?.rawError?.code ?? guildError?.code;
      if (httpStatus === 403 || apiCode === 50001) {
        console.warn(
          `Guild command registration failed with Missing Access (HTTP 403, code 50001) for guild ${config.guildId}. ` +
          `Ensure the bot is a member of that guild and was invited with the applications.commands OAuth2 scope. ` +
          `Falling back to global command registration.`
        );
      } else {
        console.warn(
          `Guild command registration failed (HTTP ${httpStatus ?? 'unknown'}, ` +
          `API code ${apiCode ?? 'unknown'}): ${guildError.message}. ` +
          `Falling back to global command registration.`
        );
      }
    }
  }

  // Global registration — either as the primary path (no GUILD_ID set) or as
  // the fallback after guild registration failed.
  try {
    await rest.put(Routes.applicationCommands(clientId), { body: slashCommands });
    console.log(`Registered ${slashCommands.length} slash command(s) globally`);
  } catch (globalError) {
    const httpStatus = globalError?.status;
    const apiCode = globalError?.rawError?.code ?? globalError?.code;
    console.error(
      `Global command registration failed (HTTP ${httpStatus ?? 'unknown'}, ` +
      `API code ${apiCode ?? 'unknown'}): ${globalError.message}`
    );
  }
}

module.exports = { loadCommands, registerCommands };
