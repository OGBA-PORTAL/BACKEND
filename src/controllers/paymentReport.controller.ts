import { Request, Response } from 'express';
import {
    buildPaymentReport,
    ReportQuery,
    setGatewayRule,
    setPaymentGatewayFee,
} from '../services/paymentReport.service.js';
import { catchAsync } from '../utils/catchAsync.js';
import { logAudit } from '../utils/auditLogger.js';

export const getPaymentReport = catchAsync(async (req: Request, res: Response) => {
    const data = await buildPaymentReport(req.query as ReportQuery);
    res.json({ status: 'success', data });
});

export const putGatewayRule = catchAsync(async (req: Request, res: Response) => {
    await setGatewayRule(req.body, req.user.id);
    await logAudit({
        userId: req.user.id,
        action: 'GATEWAY_RULE_SET',
        resource: 'payment_settings',
        resourceId: '1',
        details: req.body,
        req,
    });
    res.json({ status: 'success' });
});

export const patchGatewayFee = catchAsync(async (req: Request, res: Response) => {
    await setPaymentGatewayFee(String(req.params.id), req.body.gatewayFee);
    await logAudit({
        userId: req.user.id,
        action: 'GATEWAY_FEE_SET',
        resource: 'online_payments',
        resourceId: String(req.params.id),
        details: { gatewayFee: req.body.gatewayFee },
        req,
    });
    res.json({ status: 'success' });
});
