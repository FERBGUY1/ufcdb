-- 2026-12-18 fighter aliases: alternate names (married / legal / ring names, source
-- spellings) searched by GET /api/search and GET /api/fighters?search= (routes/fighterSearch.js).
-- aliases_search is kept by the trigger below: lowercased, accent-stripped aliases joined
-- with ' | ', so 'lourenco' finds 'Lourenço'. Safe to re-run.

alter table fighters add column if not exists aliases text[] not null default '{}';
alter table fighters add column if not exists aliases_search text;

create or replace function fighters_aliases_search() returns trigger
language plpgsql as $$
begin
  new.aliases_search := nullif(translate(lower(array_to_string(new.aliases, ' | ')),
    'áàâãäåāăąçćčďđéèêëēėęěíìîïīįłñńňóòôõöøōőřśšşșťțúùûüūůűųýÿźżž',
    'aaaaaaaaacccddeeeeeeeeiiiiiilnnnoooooooorssssttuuuuuuuuyyzzz'), '');
  return new;
end
$$;

drop trigger if exists fighters_aliases_search on fighters;
create trigger fighters_aliases_search
  before insert or update of aliases on fighters
  for each row execute function fighters_aliases_search();

-- Seed: 118 aliases on 115 fighters. Hand-picked names (Valesca Machado, the Sherdog
-- spellings, married names from the 2026-10-16 merges and the reimport alias map), plus
-- the Sherdog profile name wherever it is a different name rather than a punctuation /
-- word-order / middle-name variant of the DB name. Two Sherdog names that are other rows'
-- real names (Eduardo Henrique, Jose Luiz) were left out. Keyed by fighter id.
update fighters set aliases = array['Heili Alateng'] where id = '20522572-b62d-4392-a486-f0d6c9c4c894';  -- Alatengheili Alatengheili (Sherdog profile name)
update fighters set aliases = array['Alberto Emiliano Pereira'] where id = 'ce843172-25d8-43e9-80d8-522be6ea3697';  -- Alberto Uda (Sherdog profile name)
update fighters set aliases = array['Alexey Kunchenko'] where id = 'dbe7c69c-2de7-49c0-b868-aa7a5891b54d';  -- Aleksei Kunchenko (Sherdog profile name)
update fighters set aliases = array['Alexey Oleynik'] where id = '6436b890-1eb2-4b71-9676-479765c5a09a';  -- Aleksei Oleinik (Sherdog profile name)
update fighters set aliases = array['Alessandro Ricci'] where id = '44106556-d7b8-4278-8d2e-10ee966d4ae2';  -- Alex Ricci (Sherdog profile name)
update fighters set aliases = array['Alex Munoz'] where id = 'ec45fcd1-04d4-415f-a3b2-9dc5551aca4f';  -- Alexander Munoz (Sherdog profile name)
update fighters set aliases = array['Alexander Romanov'] where id = '1cfe57ed-8d40-45a9-b9ed-15cd61d20c4a';  -- Alexandr Romanov (Sherdog profile name)
update fighters set aliases = array['Amanda Bobby Brundage'] where id = '259e4932-abce-43a9-bb1b-7cd35fe34e86';  -- Amanda Cooper (Sherdog profile name)
update fighters set aliases = array['Qileng Aori'] where id = 'ee336bdd-5e41-4112-80e3-3114db17664b';  -- Aoriqileng Aoriqileng (Sherdog profile name)
update fighters set aliases = array['Bernardo Sopai'] where id = '286f53b8-0682-422d-b8d6-14360ac0c601';  -- Benardo Sopaj (Sherdog profile name)
update fighters set aliases = array['Benoit St Denis'] where id = '2533de98-e013-4968-81d5-1209600ff860';  -- Benoit Saint Denis (Sherdog profile name)
update fighters set aliases = array['Bharat Khandare'] where id = '0612303e-f152-4dfd-9629-f891265c5efc';  -- Bharat Kandare (Sherdog profile name)
update fighters set aliases = array['Beatriz Mesquita'] where id = '5d153499-a362-4bf8-b580-f21d1e27c7f6';  -- Bia Mesquita (Sherdog profile name)
update fighters set aliases = array['Mike Mathetha'] where id = '86ceeff3-fd8b-4e1d-81ec-5bdb6286b935';  -- Blood Diamond (Sherdog profile name)
update fighters set aliases = array['Bradley Scott'] where id = 'a32eb644-40eb-4e38-a205-4ead678d50b7';  -- Brad Scott (Sherdog profile name)
update fighters set aliases = array['Brianna Van Buren'] where id = '1fb4e2fe-1890-4721-b0bf-56f18ca19321';  -- Brianna Fortino (married name (reimport alias map))
update fighters set aliases = array['Bruno Mesquita'] where id = 'a3b8ad40-905d-47a5-a207-77d3025cfda6';  -- Bruno Korea (Sherdog profile name)
update fighters set aliases = array['Cameron Rowston'] where id = 'a3f81f87-5c4c-4604-8754-2eeb245a75fc';  -- Cam Rowston (Sherdog profile name)
update fighters set aliases = array['Charlie Radtke'] where id = '4debc30f-db0b-4cff-9928-11e42bdad155';  -- Charles Radtke (reimport alias map)
update fighters set aliases = array['Jose Mariscal'] where id = '6eca81b8-41b4-453a-8bb1-2ca9bbc4c1c5';  -- Chepe Mariscal (Sherdog profile name)
update fighters set aliases = array['Cheyanne Buys'] where id = '017a8780-5770-477e-8d8a-1a382d6da5f1';  -- Cheyanne Vlismas (married name (merged row 2026-10-16))
update fighters set aliases = array['Christopher Mario Beal'] where id = '8ea39940-e367-4439-b004-b6a8a90dc5a8';  -- Chris Beal (Sherdog profile name)
update fighters set aliases = array['Christopher Ewert'] where id = 'a805c8d2-4f5b-4ad8-b5ee-3034cd5a7d86';  -- Chris Ewert (Sherdog spelling)
update fighters set aliases = array['Phil Brooks'] where id = '7c19160e-bad6-4155-9a9e-b7c34834d32e';  -- CM Punk (Sherdog profile name)
update fighters set aliases = array['Costas Philippou'] where id = '92f9af6e-1f23-4f03-a25b-eedb7ae93495';  -- Constantinos Philippou (Sherdog profile name)
update fighters set aliases = array['Cris Cyborg', 'Cris Justino', 'Cristiane Santos'] where id = 'ea6abf0c-f556-45dd-a970-199db6ca360d';  -- Cristiane Justino (ring / legal names)
update fighters set aliases = array['Daniel Stittgen'] where id = '8566bb9e-794a-45ef-9ff6-97af9556c699';  -- Dan Stittgen (Sherdog profile name)
update fighters set aliases = array['Dan Spohn'] where id = '5ed3ec39-d539-4a7d-a7e1-96afafb623ff';  -- Daniel Spohn (Sherdog profile name)
update fighters set aliases = array['Daniel Downes'] where id = 'e2adcae0-d7b9-4216-aefe-0d7be62af3d6';  -- Danny Downes (Sherdog profile name)
update fighters set aliases = array['Darya Zhelezniakova', 'Darya Zheleznyakova'] where id = 'd71e2059-7cc8-4971-90f8-efe7156205bb';  -- Daria Zhelezniakova (merged row 2026-10-16; Sherdog profile name)
update fighters set aliases = array['Tank Abbott'] where id = '10c10444-dcb0-4fe9-86c6-a57ef9d6530f';  -- David Abbott (ring name (reimport alias map))
update fighters set aliases = array['Dmitry Smoliakov'] where id = 'c12223ff-0915-4c8b-a8b3-9845a380c53e';  -- Dmitrii Smoliakov (Sherdog profile name)
update fighters set aliases = array['Dmitriy Sosnovskiy'] where id = 'fca6cb6a-a6eb-48bb-97de-2e4fd59a3741';  -- Dmitry Sosnovskiy (Sherdog profile name)
update fighters set aliases = array['Gabriel Green'] where id = '790e2b7a-82e3-455a-b06c-0a85d2f30356';  -- Gabe Green (Sherdog profile name)
update fighters set aliases = array['Gabriel Lourenço'] where id = '96cdcfa3-81c7-430a-b1ab-4f2dd40af244';  -- Gabriel Lorenco (Sherdog spelling)
update fighters set aliases = array['Giovanna Canuto'] where id = '5d08684c-3a89-428a-aa3d-727d95a4cecd';  -- Gigi Canuto (Sherdog profile name)
update fighters set aliases = array['Godofredo Castro'] where id = '68ed8f20-6a5b-40bf-bf29-4d314a3c60c5';  -- Godofredo Pepey (Sherdog profile name)
update fighters set aliases = array['He-Man Ali Gipson'] where id = 'd8f3e892-e81a-4117-a0cc-a5732bae7b8c';  -- He-Man Gipson (Sherdog profile name)
update fighters set aliases = array['Enrique Briones'] where id = '7008825e-3b1c-4760-a0fa-dd7a3e31ace0';  -- Henry Briones (Sherdog profile name)
update fighters set aliases = array['Isaac Villanueva'] where id = '05ed816a-e2d7-4c30-b3cb-7c9d021fcb8e';  -- Ike Villanueva (Sherdog profile name)
update fighters set aliases = array['Ronaldo Souza'] where id = '5c1c4385-4845-4899-9a72-7b70806e7f22';  -- Jacare Souza (Sherdog profile name)
update fighters set aliases = array['Jim Hettes'] where id = '61a1b3ab-9c0e-4b91-895d-b3e2df3f6e17';  -- Jimy Hettes (Sherdog profile name)
update fighters set aliases = array['Joseph Duffy'] where id = 'b0463c97-c014-44d3-9e04-8afa98e88a06';  -- Joe Duffy (Sherdog profile name)
update fighters set aliases = array['John Olav Einemo'] where id = '25eb3bc6-a2aa-47f1-b348-431b6b1f8803';  -- Jon Olav Einemo (Sherdog profile name)
update fighters set aliases = array['Joe Gigliotti'] where id = '321f28c8-b803-470e-b6d0-adf6bf02b8fe';  -- Joseph Gigliotti (Sherdog profile name)
update fighters set aliases = array['Joshua Culibao'] where id = 'dbc1556c-25ea-4802-818b-079f9da148fa';  -- Josh Culibao (Sherdog profile name)
update fighters set aliases = array['Juan Puig'] where id = '3c2d0848-91d1-432c-a289-7ea4cba0b449';  -- Juan Manuel Puig (reimport alias map)
update fighters set aliases = array['Katlyn Chookagian'] where id = '9a9e8783-8e79-40cf-956b-9ac1ede20705';  -- Katlyn Cerminara (married name (merged row 2026-10-16))
update fighters set aliases = array['Rodrigo Vargas'] where id = 'e4cc185f-298f-4534-89b0-da16a3b846db';  -- Kazula Vargas (Sherdog profile name)
update fighters set aliases = array['Kalinn Williams'] where id = '77116991-d55c-4816-bce8-b47a07a99a8e';  -- Khaos Williams (Sherdog profile name)
update fighters set aliases = array['Bobby Green'] where id = '9a33ad89-9087-4737-888f-9a8df9b3711b';  -- King Green (former name (reimport alias map))
update fighters set aliases = array['Kiru Singh Sahota'] where id = 'f1a8fee4-d88f-4788-bd6e-eafb273ea205';  -- Kiru Sahota (reimport alias map)
update fighters set aliases = array['Kang Kyung-ho'] where id = '77c4cd8f-406c-413e-94d4-e6e4dc98e3fa';  -- Kyung Ho Kang (reimport alias map)
update fighters set aliases = array['Lara Fritzen'] where id = '396ddb91-bcc7-48dc-844e-679473dd5286';  -- Lara Procopio (Sherdog profile name)
update fighters set aliases = array['Livia Renata Souza'] where id = 'ffd05a9d-d7d2-4002-b212-e69edbe3997d';  -- Livinha Souza (reimport alias map)
update fighters set aliases = array['Konklak Suphisara'] where id = '3fbeed6a-3c77-49ac-99f7-52f788231020';  -- Loma Lookboonmee (Sherdog profile name)
update fighters set aliases = array['Lupita Godinez'] where id = '31dee023-23bf-4856-8fd6-8d45bc33792e';  -- Loopy Godinez (Sherdog profile name)
update fighters set aliases = array['Mehemmedali Osmanli'] where id = '1ffc3688-71cf-46b1-8182-e1bf0e19447e';  -- Mahammadali Osmanli (Sherdog spelling)
update fighters set aliases = array['Maia Kahaunaele'] where id = '0202e89f-3c11-480f-b08e-50ec4a44a695';  -- Maia Stevenson (Sherdog profile name)
update fighters set aliases = array['Leomana Martinez'] where id = '305523ab-9431-4474-b5fe-edae880e930d';  -- Mana Martinez (Sherdog profile name)
update fighters set aliases = array['Manny Gamburyan'] where id = 'f4dc9f5f-b176-46d5-bd1c-51f75c975dea';  -- Manvel Gamburyan (Sherdog profile name)
update fighters set aliases = array['Marcos Rosa Mariano'] where id = 'd2d4ad35-91b5-432e-b5ef-ef43aa4b1dbf';  -- Marcos Mariano (reimport alias map)
update fighters set aliases = array['Marcus Almeida'] where id = 'a9698a9d-ef9c-4899-9cb2-9d4aadaf761a';  -- Marcus Buchecha (Sherdog profile name)
update fighters set aliases = array['Matt Riddle'] where id = '3260d717-0f65-4749-a307-27ff897726d8';  -- Matthew Riddle (Sherdog profile name)
update fighters set aliases = array['Michelle Waterson'] where id = 'a5e1f432-ae94-40cb-8119-5b0d26183e08';  -- Michelle Waterson-Gomez (married name)
update fighters set aliases = array['Michael Guymon'] where id = '5cf1b988-8447-4245-8feb-9ea7ea3c23fc';  -- Mike Guymon (Sherdog profile name)
update fighters set aliases = array['Montserrat Rendon'] where id = 'b87cdfd9-c019-4596-ba2a-b1759d51156a';  -- Montse Rendon (Sherdog profile name)
update fighters set aliases = array['Montserrat Ruiz'] where id = '3fb87d14-3f3f-4b03-ac37-5b62bd343707';  -- Montserrat Conejo Ruiz (reimport alias map)
update fighters set aliases = array['Muhammadjon Naimov'] where id = 'c292d552-a1bb-4631-a89e-1347cbb76d09';  -- Muhammad Naimov (Sherdog profile name)
update fighters set aliases = array['Nathan Maness'] where id = 'c422f5b1-f4ca-47e5-a866-97f5a8d262fe';  -- Nate Maness (Sherdog profile name)
update fighters set aliases = array['Nico Musoke'] where id = 'e431494f-a81b-4dbd-ad33-31e1d8e103b8';  -- Nicholas Musoke (reimport alias map)
update fighters set aliases = array['Oliver Schmid'] where id = 'ba118615-4ff4-4053-96ce-4d4e614a2008';  -- Ollie Schmid (Sherdog profile name)
update fighters set aliases = array['Ovince St Preux'] where id = 'f89468c8-d239-4516-99a1-7e03d30b677c';  -- Ovince Saint Preux (Sherdog profile name)
update fighters set aliases = array['Osman Diaz'] where id = 'b14c1afa-ca8b-488b-8b1c-a848f69d4421';  -- Ozzy Diaz (Sherdog profile name)
update fighters set aliases = array['Patrick Holohan'] where id = 'ceeb1d65-e1ea-4176-a009-31ea3301a5ef';  -- Paddy Holohan (Sherdog profile name)
update fighters set aliases = array['Patrick Mix'] where id = 'd9a0fd58-cd84-4c0e-baf6-386babb77cb7';  -- Patchy Mix (Sherdog profile name)
update fighters set aliases = array['Patricio Freire'] where id = '51cda280-d0c0-4765-9ac4-e386832e7583';  -- Patricio Pitbull (Sherdog profile name)
update fighters set aliases = array['Philip Rowe'] where id = '6230935d-8fe2-4ca0-8868-6c8e31db5ff0';  -- Phil Rowe (Sherdog profile name)
update fighters set aliases = array['Phil De Fries'] where id = 'ad652307-654a-4a7c-82e1-22825ab47269';  -- Philip De Fries (Sherdog profile name)
update fighters set aliases = array['Raffael Cerqueira'] where id = '6a296363-00dd-4d1b-84ee-92d6040ae11a';  -- Rafael Cerqueira (Sherdog profile name)
update fighters set aliases = array['Ramazonbek Temirov'] where id = '923325e5-791f-4cfb-a00a-fbde95fcce8e';  -- Ramazan Temirov (Sherdog profile name)
update fighters set aliases = array['Junior Hernandez'] where id = '8e7aecd9-0321-4ba2-8816-2e03c7e56bc4';  -- Ramiro Hernandez (reimport alias map)
update fighters set aliases = array['Renato Carneiro'] where id = '250ff5c4-b8f6-4df8-b708-14ca221263c9';  -- Renato Moicano (Sherdog profile name)
update fighters set aliases = array['Richard Harris'] where id = '389079f4-27f7-463a-9646-d150e7809ffc';  -- RJ Harris (Sherdog profile name)
update fighters set aliases = array['Robert Emerson'] where id = 'c5f47eac-21d4-4b8b-83d0-d6d01c4a91d6';  -- Rob Emerson (Sherdog profile name)
update fighters set aliases = array['Bubba McDaniel'] where id = 'f4f1f81a-ce3d-432b-a875-f720ea2144e4';  -- Robert McDaniel (Sherdog profile name)
update fighters set aliases = array['Robbie Peralta'] where id = 'b95b6cd4-c7a5-4514-98c4-6eba93ee6680';  -- Robert Peralta (Sherdog profile name)
update fighters set aliases = array['Roberto Sanchez'] where id = 'b3375064-eefa-43f1-a9b1-e70149aef31d';  -- Robert Sanchez (Sherdog profile name)
update fighters set aliases = array['Zhu Rong'] where id = '84a61b49-1610-4448-89c6-cf5764634764';  -- Rongzhu Rongzhu (Sherdog profile name)
update fighters set aliases = array['Rony Mariano Bezerra'] where id = '3838c603-3499-4d13-9429-b54f965c0b01';  -- Rony Jason (Sherdog profile name)
update fighters set aliases = array['Sako Chivitchyan'] where id = '6eaea562-08a6-4a97-a82a-777e6fbeb01d';  -- Sako Chivitchian (Sherdog profile name)
update fighters set aliases = array['Saparbek Safarov'] where id = 'fa8c50ea-1788-44c4-9f18-488fdd113353';  -- Saparbeg Safarov (Sherdog profile name)
update fighters set aliases = array['Sharabutdin Magomedov'] where id = 'a392aebe-a82c-471b-ac94-1fd2afed2921';  -- Shara Magomedov (Sherdog profile name)
update fighters set aliases = array['Shaqueme Rock'] where id = 'f582e744-8c56-485d-9c5a-6c93caf12cad';  -- Shem Rock (Sherdog profile name)
update fighters set aliases = array['Stanley Dorsainvil'] where id = '9bbf9c38-a0d7-4125-8fc7-5bb85c278bee';  -- Stan Dorsainvil (Sherdog profile name)
update fighters set aliases = array['Steven Ray'] where id = 'e58d1506-0e19-43e2-96b8-438c74f5ac3e';  -- Stevie Ray (Sherdog profile name)
update fighters set aliases = array['Rangbo Sulang'] where id = 'ecabe4ac-915a-4a2a-8f1f-50f4556c16b6';  -- Sulangrangbo Sulangrangbo (Sherdog profile name)
update fighters set aliases = array['Su Mudaerji'] where id = 'ad3c0e65-d946-421f-9be3-d72047687068';  -- Sumudaerji Sumudaerji (Sherdog profile name)
update fighters set aliases = array['Tecia Torres'] where id = '29ab7e01-8bbb-4920-bf2e-47dcd3426dee';  -- Tecia Pennington (married name (reimport alias map))
update fighters set aliases = array['Tommy Petersen'] where id = '584be26c-1f31-4b86-9b9c-46825f2c1bb2';  -- Thomas Petersen (slug tommy-petersen)
update fighters set aliases = array['Timothy Cuamba'] where id = '31bc775f-5e31-45a9-aff2-eb53c6ebd0ad';  -- Timmy Cuamba (Sherdog profile name)
update fighters set aliases = array['Tim Johnson'] where id = '1844bc25-8c44-411f-8cee-11864844f1fe';  -- Timothy Johnson (Sherdog profile name)
update fighters set aliases = array['Valesca Machado'] where id = '4b1a1b88-71f2-4f96-bb9f-88ad601eecb3';  -- Tina Black (legal name (Sherdog, ufc.com slug))
update fighters set aliases = array['Thomas Gantt'] where id = '7bbe1286-14b8-4b2b-84e0-b17fb726f082';  -- Tommy Gantt (Sherdog profile name)
update fighters set aliases = array['George Tokkos'] where id = '5a55864c-d1aa-4113-9b4e-c3b46adf07f3';  -- Tuco Tokkos (Sherdog profile name)
update fighters set aliases = array['Valentine Woodburn'] where id = '3e872c62-d008-4534-89d5-977409464a0f';  -- Val Woodburn (Sherdog profile name)
update fighters set aliases = array['Veronica Macedo'] where id = '5bb0d9b9-1519-48ba-aca7-e5d1d7d396ed';  -- Veronica Hardy (married name (reimport alias map))
update fighters set aliases = array['Victoria Dudakova'] where id = '23f9a83a-9235-4327-97e6-9148e105bc23';  -- Viktoriia Dudakova (Sherdog profile name)
update fighters set aliases = array['Vlastislav Cepo'] where id = 'b162eade-f7fa-4153-81e2-baa4972fd9fa';  -- Vlasto Cepo (Sherdog profile name)
update fighters set aliases = array['Wesley Schultz'] where id = 'a47984bd-9fe2-499e-9e6e-e60d471e32fc';  -- Wes Schultz (Sherdog profile name)
update fighters set aliases = array['Lijiburen Wu'] where id = '51b8dcc1-f493-400b-8b33-a63b7ac3bf79';  -- Wulijiburen Wulijiburen (Sherdog profile name)
update fighters set aliases = array['Yana Kunitskaya'] where id = '9e218931-7b0d-4c98-96b9-7db22039d8df';  -- Yana Santos (married name (reimport alias map))
update fighters set aliases = array['Zha Yi'] where id = 'e994a73b-2098-43d5-b6a1-77a89be95e1a';  -- Yizha Yizha (Sherdog profile name)
update fighters set aliases = array['Zachary Reese'] where id = '82952deb-ae66-465f-bef8-a10ced122359';  -- Zach Reese (Sherdog profile name)
update fighters set aliases = array['Zach Scroggin'] where id = '33914201-1af2-4f29-9a65-333d5e43eeec';  -- Zachary Scroggin (Sherdog profile name)

-- Check: expect 115
select count(*) from fighters where aliases_search is not null;
