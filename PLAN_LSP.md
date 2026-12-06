# Plano 2 — VS Code LSP Bridge (`makoto-vscode-ts-lsp` + fronteira `emme-engine-lsp`)

> **Status:** Aguardando revisão/aprovação do proprietário. Nenhuma alteração de código foi iniciada.

## Objetivo

1. **Corrigir a falha de integração `tests/integration/expansion.test.ts:99` (`21/22 -> 22/22`).**
2. **Abrir arquivos `.mw` de projetos Buddy (Library Mode sem `MAIN`) no VS Code** sem erro `-32000`.
3. **Concluir a UX reativa de `EmmeTicket` na extensão VS Code**, mantendo JSON estritamente isolado na fronteira JSON-RPC do VS Code.

---

## Frente 1 — Correção da Falha `tests/integration/expansion.test.ts:99`

### Causa Raiz Comprovada
- Em `tests/integration/expansion.test.ts:97-99`, o teste edita o texto expandido trocando `função somar =` por `função somar2 =` e `a + b` por `a + b + 99.0f64`, enviando `emme/saveExpansion` com `{ uri, label: "somar", text: edited, rev }` (sem `new_label`).
- Em `makoto-emme-engine/crates/emme-host/src/engine.rs:2415-2422`, `Engine::replace_body_in_hmw_checked` só remove a 1ª linha de `new_body` quando `is_hmw_label_header(l, "somar")` casa exatamente. Como veio `somar2`, a linha não foi removida e foi inserida **dentro do corpo** de `somar`, quebrando o parser -> `NodeUpdate` falhou -> `emme/saveExpansion` caiu em `shadow_draft` (`saved: false`).

### Mudanças Planejadas
- `[MODIFY]` `makoto-emme-engine/crates/emme-host/src/engine.rs`: em `replace_body_in_hmw_checked`, reconhecer cabeçalho HMW de função (canônico ou localizado pelo template ativo) na 1ª linha de `new_body` mesmo com rótulo cosmético divergente quando `new_label` não foi solicitado; descartar esse cabeçalho cosmético e preservar `fn00000001` + rótulo `somar`, persistindo o corpo editado (`a + b + 99.0f64`).
- Preservar integralmente o fluxo explícito de renomeação quando `new_label` é enviado (`EngineOp::NodeRename` -> `NodeUpdate`).

---

## Frente 2 — Abertura de Projetos Buddy (Library Mode) + IntelliSense Dinâmico no LSP

### Diagnóstico Comprovado
- Ao abrir `examples/buddies/floem/emme/src/ns3434366132373061/fn0b2c20b3.mw`, `Sessions::document` caiu no modo single-file exigindo `MAIN` (`parser: missing MAIN (123..123)`).
- `DaemonBridge::ensure_subscribed` e `workspace_fingerprint` em `emme_engine_lsp.rs:59-215` só consideram `has_entry` quando `main.mw` existe.

### Mudanças Planejadas
- `[MODIFY]` `makoto-emme-engine/crates/emme-host/src/bin/emme_engine_lsp.rs`:
  - Estender `has_entry` e `workspace_fingerprint` para projetos biblioteca (`Emme.conf.mw` + `src/ns*` ou `Buddy.conf.mw` + `emme/src/ns*`).
  - Ligar `textDocument/completion`, `textDocument/hover` e `textDocument/signatureHelp` ao motor dinâmico do Plano 1 (`EngineOp::Complete` / `Hover` / `SignatureHelp`), serializando para JSON-RPC **somente** na saída stdio do `emme-engine-lsp`.
- `[MODIFY]` `makoto-vscode-ts-lsp/src/extension.ts`:
  - Garantir que `EmmeProjectionProvider` e o Explorer de Namespaces abram projetos biblioteca (`entry.function = "NONE"`) sem exigir `src/main.mw`.

---

## Frente 3 — UX Completa de `EmmeTicket` no VS Code

### Estado Atual Auditado
- `src/ticket.ts` já implementa os 7 helpers RPC (`create`, `read`, `draft`, `verify`, `approve`, `rerun`, `logs`) e `tests/integration/reactive-session.test.ts` já testa o ciclo ponta-a-ponta via LSP.
- Falta a interface reativa na extensão: hoje o usuário precisa digitar `ticket_id` manualmente na Command Palette.

### Mudanças Planejadas
- `[NEW]` `makoto-vscode-ts-lsp/src/ticket-view.ts`:
  - `EmmeTicketTreeProvider` (painel lateral `Emme Tickets`) agrupando tickets por estado (`recorded`, `draft`, `verified`, `awaiting_owner`, `running`, `succeeded`, `failed`), com clique direto para abrir o nó afetado.
  - Item de StatusBar (`Emme Tickets: N pendentes`) atualizado em tempo real.
- `[MODIFY]` `makoto-vscode-ts-lsp/src/extension.ts` e `package.json`:
  - Escutar notificação push `emme/ticketUpdated` do `emme-engine-lsp` atualizando TreeView + StatusBar automaticamente.
  - Adicionar ações inline na TreeView e CodeActions no editor: **Editar Draft**, **Verificar**, **Aprovar**, **Reexecutar (1x)** e **Ver Logs**.

---

## Checklist Etapa por Etapa

### Etapa 1 — Corrigir `tests/integration/expansion.test.ts:99` (`21/22 -> 22/22`)
- [ ] Reproduzir RED em `bun test tests/integration/expansion.test.ts`.
- [ ] Corrigir `Engine::replace_body_in_hmw_checked` em `makoto-emme-engine/crates/emme-host/src/engine.rs` para descartar cabeçalho cosmético divergente quando `new_label` não foi enviado.
- [ ] Validar `6/6` GREEN em `tests/integration/expansion.test.ts` sem quebrar renomeação explícita via `new_label`.

### Etapa 2 — Library Mode para Projetos Buddy + IntelliSense Dinâmico
- [ ] Estender `has_entry` e `workspace_fingerprint` em `emme_engine_lsp.rs` para bibliotecas sem `main.mw`.
- [ ] Conectar `textDocument/completion`, `hover` e `signatureHelp` ao IntelliSense dinâmico do Engine (serializando JSON apenas na fronteira stdio).
- [ ] Garantir em `src/extension.ts` que `EmmeProjectionProvider` e Explorer abram projetos Buddy (`entry.function = "NONE"`).
- [ ] Adicionar `tests/integration/buddy-library.test.ts` (RED -> GREEN).

### Etapa 3 — UX Reativa de `EmmeTicket` no VS Code
- [ ] Criar `src/ticket-view.ts` (`EmmeTicketTreeProvider` + StatusBar com contador de tickets pendentes).
- [ ] Registrar listener `client.onNotification("emme/ticketUpdated", ...)` em `src/extension.ts` e comandos/views em `package.json`.
- [ ] Adicionar botões inline e CodeActions (Editar Draft, Verificar, Aprovar, Reexecutar 1x, Ver Logs).
- [ ] Adicionar `tests/unit/ticket-view.test.ts` (RED -> GREEN).

### Etapa 4 — Validação Final
- [ ] Recompilar `emme-engine-lsp` release e rodar `bash makoto-vscode-ts-lsp/scripts/ci.sh` (`tooling`, `unit`, `build`, `integration 100%`).

---

## Verificação (Regression Gate: RED -> GREEN)
- `bun test tests/integration/expansion.test.ts` -> `6/6` passando (incluindo linha 99).
- `[NEW]` `tests/integration/buddy-library.test.ts`: abre `.mw` de projeto Buddy sem `main.mw`, valida `emme/readProjection` sem `-32000`, `emme/namespaces` e `textDocument/completion`.
- `[NEW]` `tests/unit/ticket-view.test.ts`: valida atualização da TreeView e StatusBar via push `emme/ticketUpdated`.
- Suíte completa: `bash makoto-vscode-ts-lsp/scripts/ci.sh` -> 100% verde (`tooling`, `unit`, `build`, `integration 23/23`).
