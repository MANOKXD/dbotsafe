const { EmbedBuilder } = require('discord.js');
const mongoose = require('mongoose');
const Verification = require('../database/models/Verification');
const GuildSettings = require('../database/models/GuildSettings');
const Ticket = require('../database/models/Ticket');
const { sanitizeTicketName } = require('../utils/tickets');

/** Maximum ms to wait for any single database operation before giving up. */
const DB_TIMEOUT_MS = 2500;

/**
 * Wraps a database promise so it rejects after DB_TIMEOUT_MS instead of
 * hanging indefinitely when MongoDB is buffering operations.
 */
function withDbTimeout(promise, label = 'database operation') {
  return Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(
        () => reject(new Error(`Timed out waiting for ${label} after ${DB_TIMEOUT_MS}ms`)),
        DB_TIMEOUT_MS
      )
    )
  ]);
}

/**
 * Returns true only when mongoose has an active, open connection.
 * readyState 1 === connected.
 */
function isDbConnected() {
  return mongoose.connection.readyState === 1;
}

function attachInteractionResponder(interaction) {
  if (interaction.__safeResponderAttached) {
    return interaction;
  }

  const originalReply = interaction.reply.bind(interaction);

  interaction.reply = async function safeReply(options) {
    const replyOptions = typeof options === 'string' ? { content: options } : (options || {});

    if (interaction.deferred || interaction.replied) {
      if (typeof interaction.followUp === 'function') {
        return interaction.followUp(replyOptions);
      }
      return originalReply(replyOptions);
    }

    await interaction.deferReply({ ephemeral: Boolean(replyOptions.ephemeral) });
    return interaction.editReply(replyOptions);
  };

  interaction.__safeResponderAttached = true;
  return interaction;
}

module.exports = {
  attachInteractionResponder,
  name: 'interactionCreate',
  async execute(interaction, client) {
    attachInteractionResponder(interaction);

    if (interaction.isModalSubmit()) {
      if (interaction.customId === 'help:settings:modal') {
        if (!isDbConnected()) {
          console.warn('[interactionCreate] Skipping settings modal save — database is not connected.');
          return interaction.reply({
            content: '⚠️ Settings could not be saved because the database is currently unavailable. Please try again later.',
            ephemeral: true
          });
        }

        const logChannel = interaction.fields.getTextInputValue('logChannel');
        const welcomeChannel = interaction.fields.getTextInputValue('welcomeChannel');

        try {
          await withDbTimeout(
            GuildSettings.findOneAndUpdate(
              { guildId: interaction.guild.id },
              { $set: { 'moderation.modLogChannelId': logChannel || null, 'welcome.channelId': welcomeChannel || null } },
              { upsert: true, new: true }
            ),
            'GuildSettings.findOneAndUpdate'
          );
        } catch (error) {
          console.error('[interactionCreate] Failed to save settings:', error.message);
          return interaction.reply({
            content: '⚠️ Settings could not be saved due to a database error. Please try again later.',
            ephemeral: true
          });
        }

        return interaction.reply({ content: 'Settings updated successfully.', ephemeral: true });
      }
    }

    if (interaction.isButton() || interaction.isStringSelectMenu()) {
      if (interaction.message?.interaction?.commandName === 'help') {
        return;
      }

      if (interaction.customId === 'ticket:create') {
        if (!isDbConnected()) {
          console.warn('[interactionCreate] Skipping ticket creation — database is not connected.');
          return interaction.reply({
            content: '⚠️ Tickets are temporarily unavailable because the database is offline. Please try again later.',
            ephemeral: true
          });
        }

        const channelName = sanitizeTicketName(`ticket-${interaction.user.username}`);
        const channel = await interaction.guild.channels.create({
          name: channelName,
          type: 0,
          parent: process.env.TICKET_CATEGORY_ID || null,
          permissionOverwrites: [
            { id: interaction.guild.id, deny: ['ViewChannel'] },
            { id: interaction.user.id, allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory'] }
          ]
        });

        try {
          await withDbTimeout(
            Ticket.create({
              guildId: interaction.guild.id,
              channelId: channel.id,
              creatorId: interaction.user.id,
              topic: 'Support'
            }),
            'Ticket.create'
          );
        } catch (error) {
          console.error('[interactionCreate] Failed to persist ticket record:', error.message);
          // The Discord channel was already created — inform the user but don't
          // leave them without a response.
          const errorEmbed = new EmbedBuilder()
            .setColor('#ff4444')
            .setTitle('Ticket Opened (Partial)')
            .setDescription(`Your ticket channel ${channel} was created, but the record could not be saved to the database. Some features (transcript, /close) may not work correctly.`);
          return interaction.reply({ embeds: [errorEmbed], ephemeral: true });
        }

        const embed = new EmbedBuilder()
          .setColor('#00d4ff')
          .setTitle('Ticket Opened')
          .setDescription(`Your support ticket is ready: ${channel}`);

        await interaction.reply({ embeds: [embed], ephemeral: true });
      }

      if (interaction.customId === 'verify:confirm') {
        if (!isDbConnected()) {
          console.warn('[interactionCreate] Skipping verification — database is not connected.');
          return interaction.reply({
            content: '⚠️ Verification is temporarily unavailable because the database is offline. Please try again later.',
            ephemeral: true
          });
        }

        let verification;
        try {
          verification = await withDbTimeout(
            Verification.findOne({ guildId: interaction.guild.id }),
            'Verification.findOne'
          );
        } catch (error) {
          console.error('[interactionCreate] Failed to fetch verification config:', error.message);
          return interaction.reply({
            content: '⚠️ Verification could not be completed due to a database error. Please try again later.',
            ephemeral: true
          });
        }

        if (!verification) {
          return interaction.reply({ content: 'Verification is not configured for this server.', ephemeral: true });
        }
        if (!verification.enabled) {
          return interaction.reply({ content: 'Verification is currently disabled.', ephemeral: true });
        }

        const role = interaction.guild.roles.cache.get(verification.roleId) || await interaction.guild.roles.fetch(verification.roleId).catch(() => null);
        if (!role) {
          return interaction.reply({ content: 'The verified role could not be found. Please contact a moderator.', ephemeral: true });
        }

        await interaction.member.roles.add(role).catch(() => {});
        await interaction.reply({ content: 'Verification complete. You now have access.', ephemeral: true });
      }

      if (interaction.customId.startsWith('help:')) {
        const pages = {
          'help:moderation': 'Moderation tools include /ban, /kick, /timeout, /warn, /warnings, and /clearwarnings.',
          'help:security': 'Security tools include anti-link, anti-invite, anti-spam, anti-raid, lockdown, and logging.',
          'help:tickets': 'Tickets can be opened with the panel, managed with /add, /remove, /claim, /rename, and /close.',
          'help:stats': 'Statistics are available through the live dashboard and the logging system.'
        };

        const embed = new EmbedBuilder()
          .setColor('#00d4ff')
          .setTitle('ELIJAHSEC Feature')
          .setDescription(pages[interaction.customId]);

        await interaction.reply({ embeds: [embed], ephemeral: true });
      }
      return;
    }

    if (!interaction.isChatInputCommand()) return;

    const command = client.commands.get(interaction.commandName);
    if (!command) return;

    try {
      await command.execute(interaction);
    } catch (error) {
      console.error(error);
      try {
        await interaction.reply({ content: 'An error occurred while running this command.', ephemeral: true });
      } catch (replyError) {
        console.error('Interaction reply fallback failed:', replyError);
      }
    }
  }
};
