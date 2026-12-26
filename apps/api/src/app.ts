import 'reflect-metadata';
import type { INestApplication, Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { Logger } from 'nestjs-pino';
import pino, { type DestinationStream } from 'pino';
import { AppModule } from './app.module.js';
import { FiltroErros } from './comum/filtro-erros.js';
import type { Configuracao } from './config/configuracao.js';
import { criarServicos, type Servicos } from './servicos.js';

export interface Aplicacao {
  app: INestApplication;
  servicos: Servicos;
}

/** Só os testes passam: controllers a mais (a rota de teste da idempotência online, F3-B6) e o destino do log. */
export interface OpcoesAplicacao {
  controllersExtras?: Type[];
  /**
   * Para onde o log vai em vez da saída padrão (F3-B50): o teste que confere que os 4 dígitos do vale emitido pelo ERP
   * nunca vão ao log lê o que a API escreveu. Ignorado com o log legível (`pino-pretty`).
   */
  destinoLog?: DestinationStream;
}

export async function criarAplicacao(
  config: Configuracao,
  servicos = criarServicos(config),
  opcoes: OpcoesAplicacao = {},
): Promise<Aplicacao> {
  const logger =
    opcoes.destinoLog && !config.log.legivel
      ? pino({ level: config.log.nivel }, opcoes.destinoLog)
      : pino({
          level: config.log.nivel,
          ...(config.log.legivel
            ? { transport: { target: 'pino-pretty', options: { singleLine: true } } }
            : {}),
        });
  const app = await NestFactory.create<NestExpressApplication>(
    AppModule.registrar(servicos, logger, opcoes.controllersExtras),
    {
      // Sem os parsers globais do Nest (JSON e formulário): o corpo JSON é lido pelo `CorpoJsonGuard` depois da
      // autenticação, com o limite da rota, e formulário não é aceito (decisão 199).
      bodyParser: false,
      bufferLogs: true,
      logger: config.log.nivel === 'silent' ? false : undefined,
    },
  );
  app.useLogger(app.get(Logger));
  // Só os proxies declarados em TRUST_PROXY definem o IP do cliente (limite de taxa, auditoria, historico_logins).
  app.set('trust proxy', config.trustProxy);
  logger.info(
    { ambiente: config.ambiente, trust_proxy: config.trustProxy, cookie_seguro: config.cookieSeguro },
    `API no ambiente "${config.ambiente}"`,
  );
  app.disable('x-powered-by');
  app.use(cookieParser());
  // O protocolo do PDV fica fora do prefixo (SYNC 1.4: `/sync/*`).
  app.setGlobalPrefix('api', { exclude: ['saude', 'sync/{*caminho}'] });
  app.enableCors({ origin: config.corsOrigens, credentials: true });
  app.useGlobalFilters(new FiltroErros(logger));
  app.enableShutdownHooks();
  // Trabalhadores da fila (tarefas e e-mails) nesta instância; quem só enfileira inicia o pg-boss sob demanda.
  if (config.fila.trabalhador) {
    servicos.fila.iniciar().catch((e: unknown) => logger.error({ err: e }, 'fila de trabalhos não iniciou'));
  }
  const fecharNest = app.close.bind(app);
  app.close = async () => {
    await fecharNest();
    await servicos.fechar();
  };
  return { app, servicos };
}
