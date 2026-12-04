import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createTranslator} from 'next-intl';
import {resourceKeys} from '../lib/model.ts';
const it=JSON.parse(readFileSync(new URL('../messages/it.json',import.meta.url),'utf8'));
const en=JSON.parse(readFileSync(new URL('../messages/en.json',import.meta.url),'utf8'));
test('the shared sales billing numbering namespace is localized', () => {
 const italian = createTranslator({locale: 'it', messages: it, namespace: 'documents'});
 const english = createTranslator({locale: 'en', messages: en, namespace: 'documents'});
 assert.equal(italian('SALES_BILLING'), 'Fatturazione di vendita');
 assert.equal(english('SALES_BILLING'), 'Sales billing');
});
test('sales and purchase debit notes are localized', () => {
 const codes = ['SALES_DEBIT_NOTE', 'PURCHASE_DEBIT_NOTE'];
 const labels = (locale: string, messages: typeof it) => {
   const translate = createTranslator({locale, messages, namespace: 'documents'});
   return codes.map(code => translate(code));
 };
 assert.deepEqual(labels('it', it), ['Nota di addebito di vendita', 'Nota di addebito di acquisto']);
 assert.deepEqual(labels('en', en), ['Sales debit note', 'Purchase debit note']);
});
test('quantity labels use the approved abbreviation in both locales', () => {
 const labels = (m: typeof it) => [m.taxCalculation.quantity, m.catalogItems.quantity, m.pricingItems.minimum_quantity, m.pricingItems.price_quantity, m.catalog.quantity, m.catalog.result, m.catalog.unrounded];
 assert.deepEqual(labels(it), ['Q.tà','Q.tà','Q.tà minima','Q.tà di prezzo','Q.tà (punto decimale)','Q.tà convertita','Q.tà non arrotondata']);
 assert.deepEqual(labels(en), ['Q.ty','Q.ty','Minimum Q.ty','Price Q.ty','Q.ty (decimal point)','Converted Q.ty','Unrounded Q.ty']);
});
test('user details have concise localized field and language labels without display name', () => {
 assert.deepEqual([it.fields.first_name,it.fields.last_name,it.fields.date_of_birth,it.fields.phone_number,it.fields.preferred_language], ['Nome','Cognome','Data di nascita','Telefono','Lingua predefinita']);
 assert.deepEqual([en.fields.first_name,en.fields.last_name,en.fields.date_of_birth,en.fields.phone_number,en.fields.preferred_language], ['First name','Last name','Date of birth','Phone','Default language']);
 assert.deepEqual(it.languages, {it: 'Italiano', en: 'Inglese'});
 assert.deepEqual(en.languages, {it: 'Italian', en: 'English'});
 assert.equal(it.fields.display_name, undefined);
 assert.equal(en.fields.display_name, undefined);
});
test('record counts use singular and plural in both locales', () => {
 const italian = createTranslator({locale: 'it', messages: it, namespace: 'app'});
 const english = createTranslator({locale: 'en', messages: en, namespace: 'app'});
 assert.equal(italian('records', {count: 1}), 'elemento');
 assert.equal(italian('records', {count: 2}), 'elementi');
 assert.equal(english('records', {count: 1}), 'record');
 assert.equal(english('records', {count: 2}), 'records');
});
test('Italian and English cover every resource, field and stable contract error',()=>{
 for(const section of ['app','resources','fields','errors'])assert.deepEqual(Object.keys(it[section]).sort(),Object.keys(en[section]).sort());
 // Resource labels also include local navigation containers; these are not CRUD resources.
 // settings-system-catalog is a retained label for the former route, not an authority.
 const navigationLabels=['settings','pricing','pricing-assignments','catalog','settings-catalog','settings-system','settings-master-data','settings-system-catalog','tax-management','documents','document-commercial-settings'];
 assert.deepEqual(Object.keys(it.resources).sort(),[...resourceKeys,...navigationLabels].sort());
 for(const field of ['code','name','description','is_enabled','company_id','site_id','warehouse_type_id','warehouse_id','site_type','vat_number','tax_code','address','city','province','postal_code','country_code','key','value','username','first_name','last_name','date_of_birth','phone_number','preferred_language','email']){assert.ok(it.fields[field]);assert.ok(en.fields[field])}
 for(const code of ['invalid_credentials','validation_error','forbidden','not_found','conflict','password_change_required','rate_limited','server_error']){assert.ok(it.errors[code]);assert.ok(en.errors[code])}
});
test('assignment locale sections cover specialized lifecycle actions and backend errors', () => {
 const sections = [it.pricingAssignments, en.pricingAssignments];
 assert.deepEqual(Object.keys(sections[0]).sort(), Object.keys(sections[1]).sort());
 for (const file of ['PricingAssignment.cs', 'PricingAssignmentEndpoints.cs', 'PricingAssignmentStore.cs']) {
   const source = readFileSync(new URL(`../../backend/Modules/PricingManagement/${file}`, import.meta.url), 'utf8');
   for (const [, code] of source.matchAll(/"(pricing_assignment_[a-z_]+)"/g)) {
     for (const messages of sections) assert.ok(messages[code]?.trim(), code);
   }
 }
});
