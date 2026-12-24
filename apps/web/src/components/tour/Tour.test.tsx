import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { requestFirstTour, tourPending, useTour } from '@/stores/tour';
import { placeCard, Tour } from './Tour';
import { tourSteps } from './steps';

const place = { workspaceId: 'w1', teamId: 't1', from: '/w1/team/t1', runAgents: true };
const Where = () => { const l = useLocation(); return <output>{l.pathname + l.search}</output>; };
const at = () => screen.getByRole('status').textContent;
const show = () => render(<MemoryRouter initialEntries={[place.from]}><Where /><Tour place={place} /></MemoryRouter>);

beforeEach(() => { localStorage.clear(); useTour.setState({ place }); });
afterEach(cleanup);

test('opens each step’s page, then ends where it began and does not come back by itself', () => {
  show();
  const steps = tourSteps(place, false);
  for (const [i, step] of steps.entries()) {
    expect(screen.getByRole('heading', { name: step.title })).toBeTruthy();
    if (step.path) expect(at()).toBe(step.path);
    fireEvent.click(screen.getByRole('button', { name: i === 0 ? 'Start tour' : i === steps.length - 1 ? 'Finish' : 'Next' }));
  }
  expect(at()).toBe(place.from);
  expect(useTour.getState().place).toBeNull();
  requestFirstTour();
  expect(tourPending()).toBe(false);
});

test('arrow keys move and Escape skips', () => {
  show();
  fireEvent.keyDown(window, { key: 'ArrowRight' });
  fireEvent.keyDown(window, { key: 'ArrowRight' });
  expect(screen.getByRole('heading', { name: 'Connect GitHub' })).toBeTruthy();
  fireEvent.keyDown(window, { key: 'ArrowLeft' });
  expect(screen.getByRole('heading', { name: 'Your workspace' })).toBeTruthy();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(at()).toBe(place.from);
  expect(useTour.getState().place).toBeNull();
});

test('leaves out agent steps for someone who can’t run agents, and project steps without a project', () => {
  const ids = (p: { runAgents?: boolean; teamId?: null }) => tourSteps({ ...place, ...p }, false).map((s) => s.id);
  expect(ids({ runAgents: false })).not.toContain('start');
  expect(ids({ teamId: null })).not.toContain('repository');
  expect(ids({ teamId: null })).toContain('github');
});

test('the card stays inside the window', () => {
  const card = { width: 350, height: 250 };
  const view = { width: 1200, height: 800 };
  expect(placeCard({ top: 780, left: 0, width: 200, height: 20 }, card, view)).toEqual({ top: 534, left: 214 });
  expect(placeCard({ top: 0, left: 240, width: 960, height: 800 }, card, view)).toEqual({ top: 275, left: 425 });
});
