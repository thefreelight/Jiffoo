import ts from 'typescript';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const shared = path.join(root, 'packages/shared/src');
const contracts = ['payment', 'shipping', 'tax', 'fulfillment', 'digitalDelivery', 'notification', 'identity', 'attribution', 'promotion', 'refund'];
const files = [
  'extensions/plugin-contract.ts', 'events/registry.ts',
  ...contracts.map(name => `extensions/contracts/${name}-v${name === 'notification' ? 3 : name === 'payment' ? 2 : 1}.ts`),
].map(name => path.join(shared, name));
const lifecyclePath = path.join(root, 'apps/api/src/core/admin/plugin-management/lifecycle-hooks.ts');
const runtimePath = path.join(root, 'apps/api/src/core/extensions/runtime/contract-v1-runtime.ts');
const errorCodesPath = path.join(shared, 'error-codes.ts');

export function generateSnapshot() {
  const program = ts.createProgram([...files, lifecyclePath, runtimePath, errorCodesPath], {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
    moduleResolution: ts.ModuleResolutionKind.Node10, strict: true, skipLibCheck: true,
  });
  const checker = program.getTypeChecker();
  const source = filename => program.getSourceFile(filename);
  const declaration = (filename, name) => {
    const result = source(filename).statements.find(node => node.name?.text === name);
    if (!result) throw new Error(`Missing canonical declaration: ${name}`);
    return result;
  };
  const variable = (filename, name) => {
    for (const statement of source(filename).statements) {
      if (ts.isVariableStatement(statement)) {
        const result = statement.declarationList.declarations.find(node => node.name.getText() === name);
        if (result) return result;
      }
    }
    throw new Error(`Missing canonical variable: ${name}`);
  };
  const render = type => checker.typeToString(type, undefined, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.InTypeAlias);
  const properties = (filename, name) => checker.getTypeAtLocation(variable(filename, name).name).getProperties();
  const outputType = (symbol, location) => {
    const schema = checker.getTypeOfSymbolAtLocation(symbol, location);
    const output = schema.getProperty('_output');
    if (!output) throw new Error(`Missing canonical schema output: ${symbol.name}`);
    return render(checker.getTypeOfSymbolAtLocation(output, location));
  };
  const lines = ['// Generated from canonical Core contracts. Do not edit.', ''];
  const eventSource = files[1];
  const events = properties(eventSource, 'eventRegistry');
  lines.push('export interface EventPayloadMap {');
  for (const event of events) lines.push(`  ${JSON.stringify(event.name)}: ${outputType(event, source(eventSource))};`);
  lines.push('}', 'declare const eventRegistry: { readonly [K in keyof EventPayloadMap]: { _output: EventPayloadMap[K] } };',
    'export type EventKey = keyof typeof eventRegistry;', "export type EventPayload<K extends EventKey> = (typeof eventRegistry)[K]['_output'];");
  lines.push('export interface EventPayloadV2Map {');
  for (const event of properties(eventSource, 'eventRegistryV2')) lines.push(`  ${JSON.stringify(event.name)}: ${outputType(event, source(eventSource))};`);
  lines.push('}', 'export type VersionedEventPayload<K extends EventKey, V extends EventVersion> = V extends 2 ? K extends keyof EventPayloadV2Map ? EventPayloadV2Map[K] : never : EventPayload<K>;');
  for (const name of ['EventVersion', 'EventSubscription', 'PluginEvent', 'PluginEventHandler']) lines.push(declaration(eventSource, name).getText());
  for (const name of ['PluginFileReference', 'PluginStorageOptions', 'PluginStorage']) lines.push(declaration(files[0], name).getFullText().trim());
  for (const name of ['TaskPrincipal', 'TaskInput', 'TaskFinalFailureInput', 'TaskHandlerOptions', 'TaskStatus', 'PluginTasks', 'PluginDatabaseJson', 'PluginDatabaseParameter', 'PluginDatabaseOptions', 'PluginDatabaseResult', 'PluginDatabaseTransaction', 'PluginDatabase', 'PluginContext', 'PluginEntryModule', 'PluginBusinessErrorResponse', 'PluginMigrationDeclaration', 'PluginDatabaseDeclaration']) lines.push(declaration(files[0], name).getFullText().trim());
  lines.push('export declare class TaskPermanentError extends Error { readonly code: string; constructor(code: string, message: string); }');
  // The deliberate refusal of a plugin. The marker is a global symbol, so a
  // plugin that bundles its own copy of the class marks the error the way Core
  // recognises it. The declaration is hand-written, so the generator checks that
  // the canonical class still has exactly the members it names.
  const refusal = declaration(files[0], 'PluginBusinessError');
  const canonicalMembers = refusal.members.map(member => ts.isConstructorDeclaration(member) ? 'constructor' : member.name?.getText() ?? '');
  if ([...canonicalMembers].sort().join(',') !== '[PLUGIN_BUSINESS_ERROR],constructor,name') throw new Error(`The canonical refusal class changed: ${canonicalMembers.join(', ')}`);
  const refusalConstructor = refusal.members.find(member => ts.isConstructorDeclaration(member));
  const refusalParameters = refusalConstructor ? refusalConstructor.parameters.map(parameter => parameter.name.getText()) : [];
  if (refusalParameters.join(',') !== 'code,message,details') throw new Error(`The canonical refusal constructor changed: ${refusalParameters.join(', ')}`);
  lines.push('export declare const PLUGIN_BUSINESS_ERROR: unique symbol;');
  lines.push('export declare class PluginBusinessError extends Error { readonly code: string; readonly details?: unknown; readonly [PLUGIN_BUSINESS_ERROR]: true; name: string; constructor(code: string, message: string, details?: unknown); }');
  lines.push('export declare function isPluginBusinessError(error: unknown): error is PluginBusinessError;');
  lines.push('export declare function drainPluginTasks(options: { installationIds: string[]; deadlineMs: number; includeFinalFailure: true; advanceDueTo?: string }): Promise<{ completed: number; failed: number; cancelled: number; pending: number; future: number; unknownHooks: number }>;');
  for (const name of ['PluginRuntimeType', 'PluginHostProtocol', 'PluginCategory', 'PluginContractDeclaration'])
    lines.push(`export type ${name} = ${render(checker.getTypeAtLocation(declaration(files[0], name).name))};`);
  for (const name of ['PluginPageDeclaration', 'PluginStorefrontPageDeclaration', 'PluginUiDeclaration', 'PluginTaskDeclaration', 'PluginRepairBootstrapDeclaration',
    'PluginServiceDeclaration', 'PluginServiceDependencyDeclaration', 'PluginApiVersionRange', 'PluginLifecycleDeclaration', 'PluginManifest'])
    lines.push(declaration(files[0], name).getFullText().trim());
  // The types a generated service client compiles against.
  const promotionSource = path.join(shared, 'extensions/contracts/promotion-v1.ts');
  const publication = checker.getTypeAtLocation(variable(promotionSource, 'promotionPublicationSchema').name);
  lines.push(`export type PromotionPublication = ${render(checker.getTypeOfSymbolAtLocation(publication.getProperty('_input'), source(promotionSource)))};`);
  const advancedOrderSource = path.join(shared, 'advanced-orders.ts');
  const observation = checker.getTypeAtLocation(variable(advancedOrderSource, 'fulfillmentObservationEvidence').name);
  lines.push(`export type FulfillmentObservationEvidence = ${render(checker.getTypeOfSymbolAtLocation(observation.getProperty('_output'), source(advancedOrderSource)))};`);
  for (const name of ['BoundPrincipal', 'ProviderOutcome', 'ServiceResult', 'ProviderInvocation', 'ProviderHandler', 'PluginServiceCall', 'PluginServices', 'PluginCommerce', 'PaidOrder', 'PurchasableVariant', 'PluginCustomer', 'PluginCustomers'])
    lines.push(declaration(files[0], name).getFullText().trim()
      .replace("import('./contracts/promotion-v1').PromotionPublication", 'PromotionPublication')
      .replace("import('../advanced-orders').FulfillmentObservationEvidence", 'FulfillmentObservationEvidence'));
  lines.push(`export type ApiErrorCode = ${render(checker.getTypeAtLocation(declaration(errorCodesPath, 'ApiErrorCode').name))};`);
  lines.push(declaration(lifecyclePath, 'LifecycleContext').getText());
  const hooks = checker.getTypeAtLocation(variable(files[0], 'PLUGIN_LIFECYCLE_HOOKS').name);
  lines.push('export interface PluginLifecycleExports {');
  for (const hook of checker.getTypeArguments(hooks)) {
    if (!hook.isStringLiteral()) throw new Error('Invalid canonical lifecycle hook');
    lines.push(`  __lifecycle_${hook.value}?(context: LifecycleContext): void | Promise<void>;`);
  }
  lines.push('}', 'export type PluginModule = PluginEntryModule & PluginLifecycleExports;');
  const required = variable(runtimePath, 'requiredMethods').initializer;
  if (!ts.isObjectLiteralExpression(required)) throw new Error('Invalid canonical required methods');
  for (const name of contracts) {
    const version = name === 'notification' ? 3 : name === 'payment' ? 2 : 1;
    const filename = path.join(shared, `extensions/contracts/${name}-v${version}.ts`);
    const title = name[0].toUpperCase() + name.slice(1);
    const methods = properties(filename, `${name}V${version}Methods`);
    for (const direction of ['input', 'output']) {
      lines.push(`export interface ${title}V${version}${direction === 'input' ? 'Input' : 'Output'}Map {`);
      for (const method of methods) {
        const pair = checker.getTypeOfSymbolAtLocation(method, source(filename));
        lines.push(`  ${method.name}: ${outputType(pair.getProperty(direction), source(filename))};`);
      }
      lines.push('}');
    }
    lines.push(`export type ${title}V${version}Method = keyof ${title}V${version}InputMap;`,
      `export type ${title}V${version}Input<M extends ${title}V${version}Method> = ${title}V${version}InputMap[M];`,
      `export type ${title}V${version}Output<M extends ${title}V${version}Method> = ${title}V${version}OutputMap[M];`,
      `export interface ${title}V${version}Contract {`);
    const requiredProperty = required.properties.find(property => property.name.getText() === name);
    if (!requiredProperty || !ts.isArrayLiteralExpression(requiredProperty.initializer)) throw new Error(`Missing required methods: ${name}`);
    const requiredNames = requiredProperty.initializer.elements.map(node => node.text);
    for (const method of methods) {
      lines.push(`  ${method.name}${requiredNames.includes(method.name) ? '' : '?'}(input: ${title}V${version}Input<'${method.name}'>): ${title}V${version}Output<'${method.name}'> | Promise<${title}V${version}Output<'${method.name}'>>;`);
    }
    lines.push('}');
  }
  return `${lines.join('\n').replace(/\r\n/g, '\n')}\n`;
}

const output = path.join(root, 'packages/plugin-sdk/dist/template-types/index.d.ts');
if (process.argv[2] === '--check') {
  if (await readFile(process.argv[3] || output, 'utf8') !== generateSnapshot()) throw new Error('TYPE_SNAPSHOT_MISMATCH');
  console.log('Type snapshot matches canonical sources');
} else {
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, generateSnapshot(), 'utf8');
  console.log('Generated canonical plugin type snapshot');
}
