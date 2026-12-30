/** Accessible names and roles, the way assistive technology (and a person reading labels) finds controls. */
// @ts-expect-error The package's types are not reachable through its own "exports".
import { computeAccessibleName as nameOf } from 'dom-accessibility-api';

const label = nameOf as (el: any) => string;

export function computeAccessibleName(el: any): string {
  return label(el).replace(/\s+/g, ' ').trim();
}

export const isInaccessible = (el: any): boolean =>
  el.closest('[hidden]') !== null || el.closest('[aria-hidden=true]') !== null;

export function getRole(el: any): string {
  const explicit = el.getAttribute('role');
  if (explicit) return explicit;
  switch (el.tagName) {
    case 'A':
      return 'link';
    case 'BUTTON':
      return 'button';
    case 'SELECT':
      return 'combobox';
    case 'TEXTAREA':
      return 'textbox';
    case 'SUMMARY':
      return 'button';
    case 'INPUT':
      return (
        {
          checkbox: 'checkbox',
          radio: 'radio',
          number: 'spinbutton',
          search: 'searchbox',
          submit: 'button',
        }[el.type as string] ?? 'textbox'
      );
    default:
      return 'textbox';
  }
}
