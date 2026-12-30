import { calendar, type calendar_v3 } from '@googleapis/calendar';
import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import type { JarvisConnector } from '../../core/types.js';
import type { GoogleAuthManager } from './auth.js';

export class GoogleCalendarConnector implements JarvisConnector {
  public readonly id = 'google_calendar';
  public readonly name = 'Google Calendar';
  public readonly description =
    'Просмотр, создание, редактирование и удаление событий в Google Календаре.';

  constructor(
    private readonly auth: GoogleAuthManager,
    private readonly baseUrl: string,
    private readonly defaultTimezone: string
  ) {}

  isReady(): boolean {
    return this.auth.isAuthorized();
  }

  statusMessage(): string {
    if (!this.auth.isConfigured()) {
      return 'Не заданы GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET в .env';
    }
    if (!this.auth.isAuthorized()) {
      return `Требуется авторизация: ${this.baseUrl}/auth/google`;
    }
    return 'Подключён';
  }

  private getClient(): calendar_v3.Calendar | { error: string; authUrl: string } {
    if (!this.auth.isAuthorized()) {
      return {
        error: 'Google Workspace не авторизован.',
        authUrl: `${this.baseUrl}/auth/google`,
      };
    }
    return calendar({ version: 'v3', auth: this.auth.getAuthorizedClient() });
  }

  getTools(): ToolSet {
    return {
      calendar_list_events: tool({
        description:
          'List upcoming events from Google Calendar within a time range (defaults to next 7 days).',
        inputSchema: z.object({
          timeMinIso: z
            .string()
            .optional()
            .describe('Start of range in ISO 8601 format (defaults to now)'),
          timeMaxIso: z
            .string()
            .optional()
            .describe('End of range in ISO 8601 format (defaults to +7 days)'),
          query: z
            .string()
            .optional()
            .describe('Optional free-text search query'),
          maxResults: z.number().int().min(1).max(50).default(20),
          calendarId: z.string().default('primary'),
        }),
        execute: async ({
          timeMinIso,
          timeMaxIso,
          query,
          maxResults,
          calendarId,
        }) => {
          const client = this.getClient();
          if ('error' in client) return client;

          const now = new Date();
          const defaultMax = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

          const res = await client.events.list({
            calendarId,
            timeMin: timeMinIso ?? now.toISOString(),
            timeMax: timeMaxIso ?? defaultMax.toISOString(),
            q: query,
            maxResults,
            singleEvents: true,
            orderBy: 'startTime',
          });

          const events = (res.data.items ?? []).map((ev) => ({
            id: ev.id,
            summary: ev.summary ?? '(Без названия)',
            description: ev.description ?? '',
            location: ev.location ?? '',
            start: ev.start?.dateTime ?? ev.start?.date,
            end: ev.end?.dateTime ?? ev.end?.date,
            attendees: (ev.attendees ?? []).map((a) => ({
              email: a.email,
              responseStatus: a.responseStatus,
            })),
            htmlLink: ev.htmlLink,
          }));

          return { count: events.length, events };
        },
      }),

      calendar_create_event: tool({
        description: 'Create a new event or meeting in Google Calendar.',
        inputSchema: z.object({
          summary: z.string().min(1).describe('Event title'),
          startIso: z
            .string()
            .min(1)
            .describe('Start date-time in ISO 8601 format with offset, e.g. 2026-12-31T15:00:00+05:00'),
          endIso: z
            .string()
            .min(1)
            .describe('End date-time in ISO 8601 format with offset'),
          description: z.string().optional(),
          location: z.string().optional(),
          attendeeEmails: z
            .array(z.string().email())
            .optional()
            .describe('Optional attendee email addresses'),
          timeZone: z.string().optional(),
          calendarId: z.string().default('primary'),
        }),
        execute: async ({
          summary,
          startIso,
          endIso,
          description,
          location,
          attendeeEmails,
          timeZone,
          calendarId,
        }) => {
          const client = this.getClient();
          if ('error' in client) return client;

          const tz = timeZone ?? this.defaultTimezone;
          const res = await client.events.insert({
            calendarId,
            requestBody: {
              summary,
              description,
              location,
              start: { dateTime: startIso, timeZone: tz },
              end: { dateTime: endIso, timeZone: tz },
              attendees: attendeeEmails?.map((email) => ({ email })),
            },
          });

          return {
            created: true,
            id: res.data.id,
            summary: res.data.summary,
            start: res.data.start?.dateTime ?? res.data.start?.date,
            end: res.data.end?.dateTime ?? res.data.end?.date,
            htmlLink: res.data.htmlLink,
          };
        },
      }),

      calendar_update_event: tool({
        description: 'Update an existing event in Google Calendar by event ID.',
        inputSchema: z.object({
          eventId: z.string().min(1),
          summary: z.string().optional(),
          startIso: z.string().optional(),
          endIso: z.string().optional(),
          description: z.string().optional(),
          location: z.string().optional(),
          timeZone: z.string().optional(),
          calendarId: z.string().default('primary'),
        }),
        execute: async ({
          eventId,
          summary,
          startIso,
          endIso,
          description,
          location,
          timeZone,
          calendarId,
        }) => {
          const client = this.getClient();
          if ('error' in client) return client;

          const tz = timeZone ?? this.defaultTimezone;
          const res = await client.events.patch({
            calendarId,
            eventId,
            requestBody: {
              ...(summary !== undefined ? { summary } : {}),
              ...(description !== undefined ? { description } : {}),
              ...(location !== undefined ? { location } : {}),
              ...(startIso ? { start: { dateTime: startIso, timeZone: tz } } : {}),
              ...(endIso ? { end: { dateTime: endIso, timeZone: tz } } : {}),
            },
          });

          return {
            updated: true,
            id: res.data.id,
            summary: res.data.summary,
            start: res.data.start?.dateTime ?? res.data.start?.date,
            end: res.data.end?.dateTime ?? res.data.end?.date,
            htmlLink: res.data.htmlLink,
          };
        },
      }),

      calendar_delete_event: tool({
        description: 'Delete an event from Google Calendar by event ID.',
        inputSchema: z.object({
          eventId: z.string().min(1),
          calendarId: z.string().default('primary'),
        }),
        execute: async ({ eventId, calendarId }) => {
          const client = this.getClient();
          if ('error' in client) return client;

          await client.events.delete({ calendarId, eventId });
          return { deleted: true, eventId };
        },
      }),
    };
  }
}
